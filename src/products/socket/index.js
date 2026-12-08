import { deserializeE2E, serializeE2E } from "../../helpers/peripherals";
import { awaitReachableServer } from "../../helpers/utils";
import { getJWTToken } from "../../helpers/variables";
import { awaitRefreshToken, listenTokenReady } from "../auth/accessor";
import { io } from "socket.io-client";
import EngineApi from '../../helpers/engine_api';
import { Validator } from 'guard-object';
import { AppState } from "react-native";
import { ensureNotDestroyed, pushDestroyableTask } from "../../helpers/destruction.js";

const {
    listen_collection,
    listen_document,
    start_disconnect_write_task,
    cancel_disconnect_write_task,
    listen_user_verification
} = EngineApi;

// https://socket.io/docs/v3/emit-cheatsheet/#reserved-events
const reservedEventName = [
    'connect',
    'connect_error',
    'disconnect',
    'disconnecting',
    'newListener',
    'removeListener'
];

export const getSocketCore = (configOpts, thatConfig) => {
    const { disableAuth, authHandshake, projectUrl: overidenUrl } = configOpts || {};
    const { projectUrl, uglify, serverE2E_PublicKey, wsPrefix, extraHeaders } = thatConfig;

    ensureNotDestroyed(projectUrl);

    const restrictedRoute = [
        listen_collection,
        listen_document,
        start_disconnect_write_task,
        cancel_disconnect_write_task,
        listen_user_verification
    ].map(v => [v(), v(true)]).flat();

    let socketReadyCallback,
        socketReadyPromise,
        socketListenerList = [],
        socketListenerIte = 0;

    const makeSocketCallback = () => {
        const prevCallback = socketReadyCallback;

        socketReadyPromise = new Promise((resolve, reject) => {

            socketReadyCallback = [
                () => {
                    prevCallback?.[0]?.();
                    resolve();
                },
                () => {
                    prevCallback?.[1]?.();
                    reject();
                }
            ];
        });
    }

    makeSocketCallback();

    /**
     * @type {import('socket.io-client').Socket}
     */
    let socket;
    let hasCancelled,
        tokenListener,
        clientPrivateKey;

    const listenerCallback = (route, callback) => async function () {
        if (reservedEventName.includes(route)) {
            callback?.(...[...arguments]);
            return;
        }

        const [[args, not_encrypted], emitable] = [...arguments];
        let res;

        if (uglify) {
            res = await deserializeE2E(args, serverE2E_PublicKey, clientPrivateKey);
        } else res = args;
        const sortedArgs = discloseSocketArguments([res, not_encrypted]);

        callback?.(...sortedArgs, ...typeof emitable === 'function' ? [async function () {
            const [args, not_encrypted] = encloseSocketArguments([...arguments]);
            let res;

            if (uglify) {
                res = (await serializeE2E(args, undefined, serverE2E_PublicKey))[0];
            } else res = args;

            emitable([res, not_encrypted]);
        }] : []);
    };

    const emit = ({ timeout, promise, emittion: emittionx }) =>
        new Promise(async (resolve, reject) => {
            const [route, ...emittion] = emittionx;

            if (typeof route !== 'string')
                throw new Error(`expected ${promise ? 'emitWithAck' : 'emit'} first argument to be a string type`);

            if (restrictedRoute.includes(route))
                throw new Error(`${route} is a restricted socket path, avoid using any of ${restrictedRoute}`);

            let hasResolved, stime = Date.now();

            const timer = timeout ? setTimeout(() => {
                hasResolved = true;
                reject(new Error('emittion timeout'));
            }, timeout) : undefined;

            await socketReadyPromise;
            if (hasResolved) return;
            clearTimeout(timer);

            try {
                const thisSocket = timeout ? socket.timeout(Math.max(timeout - (Date.now() - stime), 0)) : socket;

                const lastEmit = emittion.slice(-1)[0];
                const hasEmitable = typeof lastEmit === 'function';
                const [mit, not_encrypted] = encloseSocketArguments(hasEmitable ? emittion.slice(0, -1) : emittion);

                const [reqBuilder, [privateKey]] = uglify ? await serializeE2E(mit, undefined, serverE2E_PublicKey) : [undefined, []];

                if (hasEmitable && promise)
                    throw 'emitWithAck cannot have function in it argument';

                const result = await thisSocket[promise ? 'emitWithAck' : 'emit'](route,
                    [uglify ? reqBuilder : mit, not_encrypted],
                    ...hasEmitable ? [async function () {
                        const [[args, not_encrypted]] = [...arguments];
                        let res;

                        if (uglify) {
                            res = await deserializeE2E(args, serverE2E_PublicKey, privateKey);
                        } else res = args;

                        lastEmit(...discloseSocketArguments([res, not_encrypted]));
                    }] : []
                );
                if (promise && result) {
                    resolve(discloseSocketArguments([uglify ? await deserializeE2E(result[0], serverE2E_PublicKey, privateKey) : result[0], result[1]])[0]);
                } else resolve();
            } catch (e) {
                reject(e);
            }
        });

    let initIte = 0;
    let foregroundListener;
    const clearForegroundListener = () => {
        if (!foregroundListener) return;
        foregroundListener.remove();
        foregroundListener = undefined;
    }

    const clearSocket = () => {
        if (socket) {
            socket.close();
            socket = undefined;
        }
    }

    const init = async () => {
        clearForegroundListener();
        if (hasCancelled) return;
        const instance_id = ++initIte;

        const mtoken = disableAuth ? undefined : getJWTToken(projectUrl);
        const [reqBuilder, [privateKey]] = uglify ? await serializeE2E({ a_extras: authHandshake }, mtoken, serverE2E_PublicKey) : [null, []];

        const getWsPrefix = url => url.startsWith('https') ? 'wss' : 'ws';
        const wsUrl =
            overidenUrl
                ? `${getWsPrefix(overidenUrl)}://${overidenUrl.split('://')[1]}`
                : `${wsPrefix}://${projectUrl.split('://')[1]}`;

        if (instance_id !== initIte) return;

        socket = io(wsUrl, {
            transports: ['websocket', 'polling', 'flashsocket'],
            extraHeaders,
            auth: uglify ? {
                ugly: true,
                e2e: reqBuilder.toString('base64')
            } : {
                ...mtoken ? { mtoken } : {},
                a_extras: authHandshake
            },
            reconnection: false
        });

        const reconnect = (timeout) => {
            if (initIte !== instance_id || hasCancelled) return;

            makeSocketCallback();
            const reloadIntance = async () => {
                if (!disableAuth) await awaitRefreshToken(projectUrl);
                if (initIte === instance_id && !hasCancelled) remountInit();
            }

            if (AppState.currentState === 'active') {
                awaitReachableServer(projectUrl, timeout).then(reloadIntance);
            } else {
                foregroundListener = AppState.addEventListener('change', s => {
                    if (s === 'active') {
                        clearForegroundListener();
                        reloadIntance();
                    }
                });
            }
        }

        let wasHandled;
        socket.on('connect', () => {
            if (initIte !== instance_id) return;
            socketReadyCallback[0]();
            socketReadyCallback = undefined;
        });

        socket.on('connect_error', () => {
            if (initIte !== instance_id || wasHandled) return;
            wasHandled = true;
            clearSocket();
            reconnect(3000);
        });

        socket.on('disconnect', r => {
            if (initIte !== instance_id || wasHandled) return;
            wasHandled = true;
            clearSocket();
            if (r === 'io client disconnect' || r === 'io server disconnect') {
                resultant.destroy();
            } else reconnect(true);
        });

        clientPrivateKey = privateKey;
        socketListenerList.forEach(([_, method, route, callback]) => {
            socket[method](route, callback);
        });
    }

    const remountInit = () => {
        makeSocketCallback();
        if (socket) {
            ++initIte;
            clearSocket();
        }
        init();
    }

    if (disableAuth) {
        init();
    } else {
        let lastTokenStatus;

        tokenListener = listenTokenReady(ready => {
            if (lastTokenStatus === (ready || false)) return;
            if (ready) {
                remountInit();
            } else {
                makeSocketCallback();
                ++initIte;
                clearForegroundListener();
                clearSocket();
            }
            lastTokenStatus = ready || false;
        }, projectUrl);
    }

    const resultant = {
        timeout: (timeout) => {
            if (timeout !== undefined && !Validator.POSITIVE_INTEGER(timeout))
                throw new Error(`expected a positive integer for timeout but got ${timeout}`);

            return {
                emitWithAck: function () {
                    return emit({
                        timeout,
                        promise: true,
                        emittion: [...arguments]
                    });
                }
            };
        },
        emit: function () { emit({ emittion: [...arguments] }) },
        emitWithAck: function () {
            return emit({
                emittion: [...arguments],
                promise: true
            });
        },
        on: async (route, callback) => {
            if (restrictedRoute.includes(route))
                throw new Error(`${route} is a restricted socket path, avoid using any of ${restrictedRoute}`);
            const ref = ++socketListenerIte,
                listener = listenerCallback(route, callback);

            socketListenerList.push([ref, 'on', route, listener]);
            if (socket) socket.on(route, listener);

            return () => {
                if (socket) socket.off(route, listener);
                socketListenerList = socketListenerList.filter(([id]) => id !== ref);
            }
        },
        once: async (route, callback) => {
            if (restrictedRoute.includes(route))
                throw new Error(`${route} is a restricted socket path, avoid using any of ${restrictedRoute}`);
            const ref = ++socketListenerIte,
                listener = listenerCallback(route, callback);

            socketListenerList.push([ref, 'once', route, listener]);
            if (socket) socket.once(route, listener);

            return () => {
                if (socket) socket.off(route, listener);
                socketListenerList = socketListenerList.filter(([id]) => id !== ref);
            }
        },
        destroy: (a) => {
            if (hasCancelled) return;
            hasCancelled = true;
            tokenListener?.();
            clearForegroundListener();
            clearSocket();
            socketListenerList = [];
            if (socketReadyCallback) {
                socketReadyCallback[1]('socket already disconnected');
                socketReadyCallback = undefined;
            }
            if (a !== destroyRef) autoDestroy();
        }
    };

    const destroyRef = {};
    const autoDestroy =
        pushDestroyableTask(projectUrl, () => {
            resultant.destroy(destroyRef);
        });

    Object.defineProperty(resultant, 'disconnected', {
        get() {
            return socket.disconnected;
        },
        enumerable: true,
        configurable: false
    });

    return resultant;
}

export class DoNotEncrypt {
    constructor(value) {
        this.value = value;
    }
};

const encloseSocketArguments = (args) => {
    const [encrypted, unencrypted] = [{}, {}];

    args.forEach((v, i) => {
        if (v instanceof DoNotEncrypt) {
            unencrypted[i] = v.value;
        } else encrypted[i] = v;
    });
    return [encrypted, unencrypted];
}

const discloseSocketArguments = (args = []) => {
    return args
        .map((obj, i) =>
            Object.entries(obj)
                .map(v =>
                    i ? [v[0] * 1, new DoNotEncrypt(v[1])] : [v[0] * 1, v[1]]
                )
        ).flat()
        .sort((a, b) => a[0] - b[0]).map((v, i) => {
            if (v[0] !== i) throw 'corrupted socket arguments';
            return v[1];
        });
}