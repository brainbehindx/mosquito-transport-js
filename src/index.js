import { deserializeE2E, parseToken, serializeE2E, isBrowserContext, isScreenFocused, listenScreenVisible } from "./helpers/peripherals";
import { awaitReachableServer, awaitStore, checkAreYouOk, listenReachableServer, releaseCacheStore } from "./helpers/utils";
import { CacheStore, getJWTToken, PACKAGES, Scoped } from "./helpers/variables";
import { MTCollection, batchWrite, onCollectionConnect, trySendPendingWrite } from "./products/database/index.js";
import { MTStorage } from "./products/storage";
import { ServerReachableListener } from "./helpers/listeners";
import { awaitRefreshToken, initTokenRefresher, listenToken, listenTokenReady, triggerAuthToken } from "./products/auth/accessor";
import { TIMESTAMP, DOCUMENT_EXTRACTION, FIND_GEO_JSON, GEO_JSON, TIMESTAMP_OFFSET } from "./products/database/types";
import { mfetch } from "./products/http_callable";
import { io } from "socket.io-client";
import { AUTH_PROVIDER_ID } from "./helpers/values";
import EngineApi from './helpers/engine_api';
import { Validator } from 'guard-object';
import sendMessage from "./helpers/broadcaster";
import { Buffer } from 'buffer';
import MTAuth, { purgePendingToken } from './products/auth';
import { basicClone } from './helpers/basic_clone';
import { destroyInstance, ensureNotDestroyed, initDestruction, pushDestroyableTask } from "./helpers/destruction.js";

const {
    _listenCollection,
    _listenDocument,
    _startDisconnectWriteTask,
    _cancelDisconnectWriteTask,
    _listenUserVerification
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

export class MosquitoTransport {
    constructor(config) {
        validateMTConfig(config, this);
        this.config = {
            ...config,
            dbName: config.dbName || '',
            dbUrl: config.dbUrl || '',
            serverE2E_PublicKey:
                config.serverE2E_PublicKey &&
                new Uint8Array(Buffer.from(config.serverE2E_PublicKey, 'base64')),
            maxRetries: config.maxRetries || 3,
            uglify: config.enableE2E_Encryption
        };
        const { projectUrl, extraHeaders } = this.config;

        this.config.secureUrl = projectUrl.startsWith('https');
        this.config.baseUrl = projectUrl.split('://')[1];
        this.config.wsPrefix = this.config.secureUrl ? 'wss' : 'ws';

        if (!Scoped.ReleaseCacheData)
            throw new Error(`initializeCache must be called before creating any ${this.constructor.name} instance`);

        if (!Scoped.InitializedProject[projectUrl]) {
            Scoped.InitializedProject[projectUrl] = basicClone(this.config);
            triggerAuthToken(projectUrl);
            initTokenRefresher({ config: this.config, forceRefresh: true });

            let isConnected, recentToken, cleanedUp;

            const socket =
                io(`${this.config.wsPrefix}://${this.config.baseUrl}`, {
                    transports: ['websocket', 'polling', 'flashsocket'],
                    extraHeaders,
                    auth: {
                        _m_internal: true,
                        _from_base: true
                    }
                });

            let connectionIte = 0;
            const setConnected = c => {
                isConnected = c;
                Scoped.IS_CONNECTED[projectUrl] = isConnected;
                ServerReachableListener.dispatchPersist(projectUrl, isConnected);
            }

            const onConnect = () => {
                if (cleanedUp) return;
                ++connectionIte;
                setConnected(true);
                if (recentToken) updateMountedToken();
                awaitStore().then(() => {
                    if (isConnected) trySendPendingWrite(projectUrl);
                });
            };

            const manualCheckConnection = (refresh) => {
                if (cleanedUp) return;
                const ref = ++connectionIte;

                checkAreYouOk(projectUrl, refresh).then(ok => {
                    if (ref !== connectionIte) return;
                    if (ok) {
                        onConnect();
                    } else {
                        ++connectionIte;
                        isConnected = false;
                    }
                });
            }

            manualCheckConnection();

            socket.on('_signal_signout', () => {
                this.auth().signOut();
            });

            socket.on('connect', onConnect);
            socket.on('disconnect', () => {
                manualCheckConnection(true);
            });

            const foregroundListener =
                listenScreenVisible(visible => {
                    if (visible) manualCheckConnection();
                });
            window.addEventListener('online', manualCheckConnection);
            window.addEventListener('offline', manualCheckConnection);

            const updateMountedToken = () => {
                socket.emit('_update_mounted_user', recentToken || null);
            };

            let lastEntity;

            const tokenListener =
                listenToken(token => {
                    recentToken = token;
                    if (isConnected) updateMountedToken();

                    const parseData = token && parseToken(token);
                    const tokenEntity = parseData?.entityOf || null;

                    if (
                        lastEntity !== undefined &&
                        lastEntity !== tokenEntity
                    ) {
                        setTimeout(() => {
                            const { AuthStore } = CacheStore;
                            sendMessage('auth', { projectUrl, authData: AuthStore[projectUrl] });
                        }, 90);
                    }
                    lastEntity = tokenEntity;
                }, projectUrl);

            initDestruction(projectUrl, () => {
                cleanedUp = true;

                tokenListener();
                foregroundListener();
                socket.disconnect();
                window.removeEventListener('online', manualCheckConnection);
                window.removeEventListener('offline', manualCheckConnection);

                if (projectUrl in Scoped.TokenRefreshTimer)
                    clearInterval(Scoped.TokenRefreshTimer[projectUrl]);

                delete Scoped.InitializedProject[projectUrl];

                if (projectUrl in Scoped.IS_CONNECTED)
                    delete Scoped.IS_CONNECTED[projectUrl];

                if (projectUrl in Scoped.InitiatedForcedToken)
                    delete Scoped.InitiatedForcedToken[projectUrl];

                if (projectUrl in Scoped.PrevParsedAuth)
                    delete Scoped.PrevParsedAuth[projectUrl];
            });
        }
    }

    static initializeCache(prop) {
        if (Scoped.ReleaseCacheData) throw new Error(`calling ${this.name}() multiple times is prohibited`);
        if (!isBrowserContext()) throw new Error('initializeCache(...args) should only be called in a web browser context');
        validateReleaseCacheProp({ ...prop });
        const { io, cacheProtocol } = prop;
        Scoped.ReleaseCacheData = { ...prop, isMemory: !!io || ['local-storage', undefined].includes(cacheProtocol) };
        releaseCacheStore({ ...Scoped.ReleaseCacheData });
        // purge residue tokens
        awaitStore().then(() => {
            Object.keys(CacheStore.PendingAuthPurge).forEach(k => {
                purgePendingToken(k);
            });
        });
    }

    static destroy(projectUrl) {
        return destroyInstance(projectUrl);
    }

    get isOnline() {
        return Scoped.IS_CONNECTED[this.config.projectUrl];
    }

    get user() {
        const { projectUrl } = this.config;
        const token = CacheStore.AuthStore[projectUrl]?.token;

        if (token) {
            if (Scoped.PrevParsedAuth[projectUrl]?.[0] !== token) {
                Scoped.PrevParsedAuth[projectUrl] = [token, parseToken(token)];
            }

            return Scoped.PrevParsedAuth[projectUrl][1];
        }
    }

    areYouOnline() {
        return checkAreYouOk(this.config.projectUrl);
    }

    getDatabase = (dbName, dbUrl) => {
        ConfigValidator.dbName(dbName);
        ConfigValidator.dbUrl(dbUrl);

        return {
            collection: (path) =>
                new MTCollection({
                    ...this.config,
                    path,
                    dbName,
                    dbUrl
                })
        };
    }

    collection = (path) => new MTCollection({ ...this.config, path });

    onConnect = () => onCollectionConnect({ ...this.config });

    batchWrite = (map, configx) => batchWrite({ ...this.config }, map, configx);
    auth = () => new MTAuth({ ...this.config });
    storage = () => new MTStorage({ ...this.config });
    fetchHttp = (endpoint, init, config) => mfetch(endpoint, init, { ...this.config, method: config });
    listenReachableServer = (callback) => listenReachableServer(callback, this.config.projectUrl);

    getSocket = (configOpts) => {
        const { disableAuth, authHandshake, projectUrl: overidenUrl } = configOpts || {};
        const { projectUrl, uglify, serverE2E_PublicKey, wsPrefix, extraHeaders } = this.config;

        ensureNotDestroyed(projectUrl);

        const restrictedRoute = [
            _listenCollection,
            _listenDocument,
            _startDisconnectWriteTask,
            _cancelDisconnectWriteTask,
            _listenUserVerification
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
            foregroundListener();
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
            const wsUrl = overidenUrl ? `${getWsPrefix(overidenUrl)}://${overidenUrl.split('://')[1]}` : `${wsPrefix}://${projectUrl.split('://')[1]}`;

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

                if (isScreenFocused()) {
                    awaitReachableServer(projectUrl, timeout).then(reloadIntance);
                } else {
                    foregroundListener = listenScreenVisible(visible => {
                        if (visible) {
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
};

class DoNotEncrypt {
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

const validateReleaseCacheProp = (prop) => {
    Object.entries(prop).forEach(([k, v]) => {
        if (k === 'io') {
            Object.entries(v).forEach(([k, v]) => {
                if (k === 'input' || k === 'output') {
                    if (typeof v !== 'function')
                        throw new Error(`Invalid value supplied to "io.${k}", expected a function but got "${v}"`);
                } else throw new Error(`Unexpected property named "io.${k}"`);
            });
            if (!v?.input || !v?.output) throw new Error('"input" and "output" are required when "io" is provided');
        } else if (k === 'cacheProtocol') {
            if (![undefined, 'local-storage', 'indexed-db'].includes(v))
                throw new Error(`cacheProtocol must be either 'local-storage' or 'indexed-db'`);
        } else if (k === 'promoteCache') {
            if (typeof v !== 'boolean') throw new Error('promoteCache should be a boolean');
        } else if (['maxLocalDatabaseSize', 'maxLocalFetchHttpSize'].includes(k)) {
            if (!Validator.POSITIVE_INTEGER(v) || v <= 0)
                throw new Error(`Invalid value supplied to ${k}, value must be a positive integer greater than zero`);
        } else throw new Error(`Unexpected property named ${k}`);
    });
}

const ConfigValidator = {
    dbName: (v) => {
        if (v !== undefined && (typeof v !== 'string' || !v.trim()))
            throw new Error(`Invalid value supplied to dbName, value must be a non-empty string`);
    },
    dbUrl: (v) => {
        if (v !== undefined && (typeof v !== 'string' || !v.trim()))
            throw new Error(`Invalid value supplied to dbUrl, value must be a non-empty string`);
    },
    projectUrl: (v) => {
        if (typeof v !== 'string' || (!Validator.HTTPS(v) && !Validator.HTTP(v)))
            throw new Error(`Expected "projectUrl" to be valid https or http link but got "${v}"`);
        if (v.endsWith('/')) throw new Error('"projectUrl" must not end with a trailing slash "/"');
    },
    disableCache: (v) => {
        if (typeof v !== 'boolean' && v !== undefined)
            throw new Error(`Invalid value supplied to disableCache, value must be a boolean`);
    },
    maxRetries: (v) => {
        if (v <= 0 || !Validator.POSITIVE_INTEGER(v))
            throw new Error(`Invalid value supplied to maxRetries, value must be positive integer greater than zero`);
    },
    enableE2E_Encryption: (v) => {
        if (typeof v !== 'boolean' && v !== undefined)
            throw new Error(`Invalid value supplied to enableE2E_Encryption, value must be a boolean`);
    },
    serverE2E_PublicKey: (v) => {
        if (v !== undefined && (typeof v !== 'string' || !v.trim()))
            throw new Error(`Invalid value supplied to serverETE_PublicKey, value must be a non-empty string`);
    },
    extraHeaders: v => {
        if (!Validator.OBJECT(v)) throw new Error('"extraHeaders" must be an object');
        const reservedHeaders = ['mtoken', 'mosquito-token', 'init-content-type', 'content-type', 'uglified', 'entity-encoded'];

        Object.entries(v).forEach(([k, v]) => {
            if (typeof v !== 'string')
                throw new Error(`expected a string at extraHeaders.${k} but got "${v}"`);
            if (reservedHeaders.includes(v.toLowerCase()))
                throw new Error(`extraHeaders must not include any reserved props which are: ${reservedHeaders}`);
        });
    }
};

const validateMTConfig = (config, that) => {
    if (!Validator.OBJECT(config))
        throw new Error(`${that.constructor.name} config is not an object`);

    for (const [k, v] of Object.entries(config)) {
        if (!ConfigValidator[k]) throw new Error(`Unexpected property named ${k}`);
        ConfigValidator[k](v);
    }

    if (config.enableE2E_Encryption && !config.serverE2E_PublicKey)
        throw new Error('"serverE2E_PublicKey" is missing, enabling end-to-end encryption requires a public encryption key from the server');
    if (!config.projectUrl)
        throw new Error(`projectUrl is a required property in ${that.constructor.name}() constructor`);
}

export const initializeTweetNACL = (pkg) => {
    PACKAGES.tweetnacl = pkg;
}

export {
    DoNotEncrypt,
    TIMESTAMP,
    TIMESTAMP_OFFSET,
    DOCUMENT_EXTRACTION,
    FIND_GEO_JSON,
    GEO_JSON,
    parseToken,
    AUTH_PROVIDER_ID
};
