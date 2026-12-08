import { doSignOut, revokeAuthIntance } from "./index.js";
import EngineApi from "../../helpers/engine_api";
import { AuthTokenListener, TokenRefreshListener } from "../../helpers/listeners";
import { deserializeE2E, parseToken } from "../../helpers/peripherals";
import { awaitReachableServer, awaitStore, buildFetchInterface, buildFetchResult, getReachableServer, updateCacheStore } from "../../helpers/utils";
import { CacheStore, getJWTToken, Scoped } from "../../helpers/variables";
import { simplifyError } from "simplify-error";
import { Validator } from "guard-object";
import { basicClone } from "../../helpers/basic_clone";
import { ensureNotDestroyed, pushDestroyableTask } from "../../helpers/destruction.js";

export const listenToken = (callback, projectUrl) =>
    AuthTokenListener.listenToPersist(projectUrl, (t, n) => {
        if (t === undefined) return;
        callback?.(t || null, n);
    });

export const injectFreshToken = async (config, { token, refreshToken }) => {
    const { projectUrl } = config;

    CacheStore.AuthStore[projectUrl] = { token, refreshToken };
    const isEmulated = projectUrl in CacheStore.EmulatedAuth;
    if (isEmulated) delete CacheStore.EmulatedAuth[projectUrl];
    await updateTokenTimestamp(projectUrl, token);

    updateCacheStore(['AuthStore', isEmulated ? 'EmulatedAuth' : ''].filter(v => v));

    triggerAuthToken(projectUrl);
    initTokenRefresher({ config });
};

export const injectEmulatedAuth = async (config, emulatedURL) => {
    if (!Scoped.IsStoreReady) await awaitStore();
    if (typeof emulatedURL !== 'string' || (!Validator.HTTPS(emulatedURL) && !Validator.HTTP(emulatedURL)))
        throw new Error(`Expected "projectUrl" to be valid https or http link but got "${emulatedURL}"`);

    const { projectUrl } = config;
    const depended =
        Object.entries(CacheStore.EmulatedAuth)
            .find(([_, v]) => projectUrl === v);

    ensureNotDestroyed(projectUrl);

    if (emulatedURL === projectUrl)
        throw new Error(`auth instance for ${emulatedURL} cannot emulate itself`);
    if (depended)
        throw new Error(`Chain Emulation Error: this auth instance (${projectUrl}) cannot be emulated as other auth instance (${depended[0]}) is already emulating it`);

    const thisAuthStore = basicClone(CacheStore.AuthStore[projectUrl]);
    revokeAuthIntance(config, thisAuthStore);

    CacheStore.AuthStore[projectUrl] = basicClone(CacheStore.AuthStore[emulatedURL]);
    CacheStore.EmulatedAuth[projectUrl] = emulatedURL;

    updateCacheStore(['AuthStore', 'EmulatedAuth']);
    triggerAuthToken(projectUrl);
    initTokenRefresher({ config });
};

export const triggerAuthToken = async (projectUrl, isInit) => {
    if (!Scoped.IsStoreReady) await awaitStore();
    AuthTokenListener.dispatchPersist(projectUrl, CacheStore.AuthStore[projectUrl]?.token || null, isInit);
};

export const awaitRefreshToken = (projectUrl) =>
    new Promise(async (resolve, reject) => {
        try {
            if (await initTokenRefresher({ justCheck: true, config: Scoped.InitializedProject[projectUrl] })) {
                resolve();
            } else throw null;
        } catch (_) {
            try {
                ensureNotDestroyed(projectUrl);
            } catch (error) {
                reject(error);
                return;
            }
            const listener = TokenRefreshListener.listenToPersist(projectUrl, v => {
                if (v) {
                    listener();
                    resolve();
                    autoDestroy();
                }
            });

            const autoDestroy =
                pushDestroyableTask(projectUrl, () => {
                    reject('instance was unexpectedly destroyed');
                    listener?.();
                });
        }
    });

export const ensureActiveToken = async (projectUrl) => {
    ensureNotDestroyed(projectUrl);

    if (await getReachableServer(projectUrl)) {
        await awaitRefreshToken(projectUrl);
    } else {
        const emulatedURL = CacheStore.EmulatedAuth[projectUrl];
        const { token } = CacheStore.AuthStore[emulatedURL || projectUrl] || {};

        if (token && await hasTokenExpire(emulatedURL || projectUrl)) {
            throw 'unable to refreshed expired token because of unreachable internet connection';
        }
    }
}

export const listenTokenReady = (callback, projectUrl) => {
    let lastToken;
    let resetDelayTimer;
    let postCaller;

    const listener = TokenRefreshListener.listenToPersist(projectUrl, (...args) => {
        const newTruthy = !!getJWTToken(projectUrl);

        if (resetDelayTimer !== undefined) {
            if (newTruthy) {
                clearTimeout(resetDelayTimer);
                resetDelayTimer = undefined;
                postCaller = undefined;
                callback?.(...args);
            } else {
                postCaller = () => callback?.(...args);
            }
        } else if (typeof lastToken === 'boolean' && !newTruthy && lastToken) {
            callback?.(false);
            resetDelayTimer = setTimeout(() => {
                resetDelayTimer = undefined;
                if (postCaller) {
                    postCaller();
                    postCaller = undefined;
                } else callback?.(...args);
            }, 3000);
        } else callback?.(...args);

        lastToken = newTruthy;
    });

    return () => {
        postCaller = undefined;
        listener?.();
        clearTimeout(resetDelayTimer);
    }
}

export const initTokenRefresher = async ({ config, forceRefresh, justCheck, upgrade }) => {
    const { projectUrl, maxRetries } = config;
    if (!Scoped.IsStoreReady) await awaitStore();
    const { token } = CacheStore.AuthStore[projectUrl] || {};
    const emulatedURL = CacheStore.EmulatedAuth[projectUrl];

    ensureNotDestroyed(projectUrl);

    if (!justCheck) clearInterval(Scoped.TokenRefreshTimer[projectUrl]);
    if (emulatedURL) return;

    const notifyAuthReady = (value) => {
        if (justCheck) return;
        TokenRefreshListener.dispatchPersist(projectUrl, value);
        getEmulatedLinks(projectUrl).forEach(v => {
            TokenRefreshListener.dispatchPersist(v, value);
        });
    }

    if (token) {
        const rizz = () => {
            let runningProcess = Scoped.TokenRefreshProcess[projectUrl];

            if (!runningProcess || upgrade) {
                if (runningProcess) {
                    runningProcess =
                        runningProcess
                            .catch(() => 0)
                            .then(() => refreshToken(config, maxRetries, upgrade));
                } else {
                    runningProcess = refreshToken(config, maxRetries, upgrade);
                }

                Scoped.TokenRefreshProcess[projectUrl] = runningProcess;

                runningProcess.finally(() => {
                    if (Scoped.TokenRefreshProcess[projectUrl] === runningProcess) {
                        delete Scoped.TokenRefreshProcess[projectUrl];
                    }
                });
            }

            return runningProcess;
        }

        if (await hasTokenExpire(projectUrl) || forceRefresh) {
            notifyAuthReady();
            return rizz();
        } else {
            notifyAuthReady(true);
            if (justCheck) {
                return true;
            } else {
                let lastIte = 0;
                clearInterval(Scoped.TokenRefreshTimer[projectUrl]);
                Scoped.TokenRefreshTimer[projectUrl] = setInterval(async () => {
                    const iteRef = ++lastIte;
                    if (!(await hasTokenExpire(projectUrl)) || iteRef !== lastIte) return;
                    clearInterval(Scoped.TokenRefreshTimer[projectUrl]);
                    notifyAuthReady();
                    rizz();
                }, 7000);
            }
        }
    } else {
        notifyAuthReady(true);
        if (justCheck) return true;

        if (upgrade) throw new Error('Cannot upgrade empty authentication token');
    }
};

const getTimestamp = () => {
    let timestamp = performance?.now?.();
    if (isNaN(timestamp)) timestamp = Date.now();
    return timestamp;
}

const hasTokenExpire = async (projectUrl) => {
    const timestamp = Scoped.TokenTimestamping[projectUrl];
    if (!timestamp) return true;
    const uptime = getTimestamp();
    const diff = Math.abs((timestamp.time - timestamp.uptime) - (Date.now() - uptime));

    return diff >= 60_000 || (timestamp.ttl <= (uptime - timestamp.uptime));
}

const updateTokenTimestamp = async (projectUrl, token) => {
    const { exp, iat } = parseToken(token);
    Scoped.TokenTimestamping[projectUrl] = {
        ttl: ((exp * 1000) - (iat * 1000)) - 60_000,
        uptime: getTimestamp(),
        time: Date.now()
    };
}

export const getEmulatedLinks = (projectUrl) =>
    Object.entries(CacheStore.EmulatedAuth)
        .filter(([_, v]) => v === projectUrl)
        .map(v => v[0]);

const refreshToken = (builder, remainRetries = 3, upgrade) =>
    new Promise(async (resolve, reject) => {
        const { projectUrl, serverE2E_PublicKey, uglify, extraHeaders } = builder;
        let hasDone;

        try {
            ensureNotDestroyed(projectUrl);

            const { token, refreshToken: r_token } = CacheStore.AuthStore[projectUrl];

            const [reqBuilder, [privateKey]] =
                await buildFetchInterface({
                    body: { token, r_token, ...upgrade ? { data: upgrade.input } : {} },
                    uglify,
                    serverE2E_PublicKey,
                    extraHeaders
                });

            const endpoint_url =
                (upgrade ? EngineApi.upgrade_auth_token : EngineApi.refresh_auth_token)(projectUrl, uglify);

            const request = await fetch(endpoint_url, reqBuilder);

            const data = await buildFetchResult(request, uglify);

            const { result } = uglify ? await deserializeE2E(data, serverE2E_PublicKey, privateKey) : data;

            if (!CacheStore.AuthStore[projectUrl]) {
                reject(simplifyError('token_not_mounted', 'No refresh token was mounted or has been recently removed').simpleError);
                return;
            }

            CacheStore.AuthStore[projectUrl].token = result.token;
            if (upgrade && result.refreshToken)
                CacheStore.AuthStore[projectUrl].refreshToken = result.refreshToken;

            const emulationList = getEmulatedLinks(projectUrl);

            emulationList.forEach(v => {
                CacheStore.AuthStore[v] = basicClone(CacheStore.AuthStore[projectUrl]);
            });

            await updateTokenTimestamp(projectUrl, result.token);

            resolve(result.token);
            hasDone = true;
            
            const isInit = !Scoped.InitiatedForcedToken[projectUrl];

            triggerAuthToken(projectUrl, isInit);
            if (isInit) Scoped.InitiatedForcedToken[projectUrl] = true;

            emulationList.forEach(v => {
                triggerAuthToken(v, isInit);
                if (isInit) Scoped.InitiatedForcedToken[v] = true;
            });
            updateCacheStore(['AuthStore']);
            initTokenRefresher({ config: builder });
        } catch (e) {
            if (hasDone) {
                console.error('refreshToken done err:', e);
                return;
            }
            if (e.simpleError) {
                console.error(`refreshToken error: ${e.simpleError?.message}`);
                if (upgrade) {
                    initTokenRefresher({ config: builder });
                } else doSignOut({ ...builder });
                reject(e.simpleError);
            } else if (remainRetries <= 0) {
                setTimeout(() => {
                    initTokenRefresher({ config: builder });
                }, 3000);

                reject(
                    simplifyError('retry_limit_reached', 'The retry limit has been reach and execution prematurely stopped').simpleError
                );
                console.error(`refreshToken retry limit exceeded err:`, e);
            } else {
                awaitReachableServer(projectUrl, true)
                    .then(() => {
                        refreshToken(builder, remainRetries - 1).then(resolve, reject);
                    })
                    .catch(reject);
            }
        }
    });