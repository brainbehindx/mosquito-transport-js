import { Platform } from "react-native";
import { io } from "socket.io-client";
import EngineApi from "../../helpers/engine_api";
import { awaitReachableServer, awaitStore, buildFetchInterface, buildFetchResult, updateCacheStore } from "../../helpers/utils";
import { CacheStore, getJWTToken, Scoped } from "../../helpers/variables";
import { awaitRefreshToken, getEmulatedLinks, initTokenRefresher, injectEmulatedAuth, injectFreshToken, listenToken, triggerAuthToken } from "./accessor";
import { deserializeE2E, parseToken, serializeE2E } from "../../helpers/peripherals";
import { simplifyCaughtError, simplifyError } from "simplify-error";
import { basicClone } from "../../helpers/basic_clone";
import { ensureNotDestroyed, pushDestroyableTask } from "../../helpers/destruction";

const {
    _listenUserVerification,
    _signOut,
    _customSignin,
    _customSignup,
    _googleSignin,
    _appleSignin
} = EngineApi;

export default class MTAuth {
    constructor(config) {
        this.builder = { ...config };
    }

    customSignin = (email, password) => doCustomSignin(this.builder, email, password);

    customSignup = (email, password, name, metadata) => doCustomSignup(this.builder, email, password, name, metadata);

    googleSignin = (token, metadata) => doGoogleSignin(this.builder, token, metadata);

    appleSignin = (token, metadata) => doAppleSignin(this.builder, token, metadata);

    facebookSignin() {
        throw 'unsupported method call';
    }

    twitterSignin() {
        throw 'unsupported method call';
    }

    githubSignin() {
        throw 'unsupported method call';
    }

    listenVerifiedStatus(callback, onError) {
        const { projectUrl, serverE2E_PublicKey, uglify, baseUrl, wsPrefix } = this.builder;

        let socket,
            hasCancelled,
            lastToken = getJWTToken(projectUrl) || null,
            lastInitRef = 0;

        const init = async () => {
            const processID = ++lastInitRef;
            await awaitRefreshToken(projectUrl);

            if (processID !== lastInitRef || hasCancelled) return;

            const mtoken = getJWTToken(projectUrl);

            if (!mtoken) {
                onError?.(simplifyError('user_login_required', 'You must be signed-in to use this method').simpleError);
                return;
            }

            const [reqBuilder, [privateKey]] =
                uglify
                    ? await serializeE2E({ mtoken }, undefined, serverE2E_PublicKey)
                    : [null, []];

            if (processID !== lastInitRef || hasCancelled) return;
            socket = io(`${wsPrefix}://${baseUrl}`, {
                transports: ['websocket', 'polling', 'flashsocket'],
                auth: {
                    ...uglify ? { e2e: reqBuilder.toString('base64') } : { mtoken },
                    _m_internal: true,
                    _m_route: _listenUserVerification(uglify)
                }
            });

            socket.on("onVerificationChanged", async ([err, verified]) => {
                if (err) {
                    onError?.(simplifyCaughtError(err).simpleError);
                } else {
                    callback?.(uglify ? await deserializeE2E(verified, serverE2E_PublicKey, privateKey) : verified);
                }
            });
        };

        init();

        const tokenListener = listenToken(t => {
            if ((t || null) !== lastToken) {
                socket?.close?.();
                init();
            }
            lastToken = t;
        }, projectUrl);

        const canceller = () => {
            if (hasCancelled) return;
            hasCancelled = true;
            socket?.close?.();
            tokenListener?.();
        }

        const autoDestroy = pushDestroyableTask(this.builder.projectUrl, canceller);

        return () => {
            autoDestroy();
            canceller();
        };
    }

    listenAuthToken = (callback) => {
        const listener = listenToken(callback, this.builder.projectUrl);

        const autoDestroy = pushDestroyableTask(this.builder.projectUrl, listener);

        return () => {
            autoDestroy();
            listener();
        };
    }

    getRefreshToken = async () => {
        await awaitStore();
        return CacheStore.AuthStore[this.builder.projectUrl]?.refreshToken;
    }

    getRefreshTokenData = async () => {
        await awaitStore();
        const { refreshToken } = CacheStore.AuthStore[this.builder.projectUrl] || {};
        return refreshToken && parseToken(refreshToken);
    }

    getAuthToken = () =>
        new Promise(resolve => {
            const l = listenToken(t => {
                l();
                resolve(t || null);
            }, this.builder.projectUrl);
        });

    listenAuth = (callback) => {
        let hasTrig;
        let acrData;
        const forceChangedNode = [['entityOf'], ['passwordVerified'], ['disabled'], ['authVerified'], ['sub'], ['email']];

        const listener = listenToken((t, initToken) => {
            const { refreshToken } = CacheStore.AuthStore[this.builder.projectUrl] || {};
            const parseData = t && parseToken(t);

            if (
                acrData !== (acrData = JSON.stringify(parseData?.acr ?? null)) ||
                !hasTrig ||
                forceChangedNode.some(([k, v]) => parseData?.[k] !== v) ||
                initToken
            ) {
                callback(t ? {
                    ...parseData,
                    tokenManager: {
                        refreshToken,
                        accessToken: t
                    }
                } : null);
            }

            forceChangedNode.forEach(v => {
                v[1] = parseData?.[v[0]];
            });
            hasTrig = true;
        }, this.builder.projectUrl);

        const autoDestroy = pushDestroyableTask(this.builder.projectUrl, listener);

        return () => {
            autoDestroy();
            listener();
        };
    }

    getAuth = () =>
        new Promise(resolve => {
            const l = this.listenAuth(d => {
                l();
                resolve(d);
            });
        });

    signOut = () => doSignOut(this.builder);

    forceRefreshToken = () => initTokenRefresher({ config: this.builder, forceRefresh: true });

    emulate = async (projectUrl) => {
        await injectEmulatedAuth(this.builder, projectUrl);
    }

    upgrade = (input) =>
        initTokenRefresher({ config: this.builder, forceRefresh: true, upgrade: { input } });
};

const doCustomSignin = (builder, email, password) => new Promise(async (resolve, reject) => {
    const { projectUrl, serverE2E_PublicKey, uglify, extraHeaders } = builder;

    try {
        ensureNotDestroyed(projectUrl);

        await awaitStore();
        const thisAuthStore = basicClone(CacheStore.AuthStore[projectUrl]);

        const [reqBuilder, [privateKey]] =
            await buildFetchInterface({
                body: { data: { email, password }, platform: Platform.OS },
                serverE2E_PublicKey,
                uglify,
                extraHeaders
            });

        const data = await buildFetchResult(await fetch(_customSignin(projectUrl, uglify), reqBuilder), uglify);

        const r = uglify ? await deserializeE2E(data, serverE2E_PublicKey, privateKey) : data;

        revokeAuthIntance(builder, thisAuthStore);
        injectFreshToken(builder, r.result);

        resolve({
            user: parseToken(r.result.token),
            token: r.result.token,
            refreshToken: r.result.refreshToken
        });
    } catch (e) {
        reject(simplifyCaughtError(e).simpleError);
    }
});

const doCustomSignup = (builder, email, password, name, metadata) => new Promise(async (resolve, reject) => {
    const { projectUrl, serverE2E_PublicKey, uglify, extraHeaders } = builder;

    try {
        ensureNotDestroyed(projectUrl);

        await awaitStore();
        const thisAuthStore = basicClone(CacheStore.AuthStore[projectUrl]);

        const [reqBuilder, [privateKey]] = await buildFetchInterface({
            body: {
                data: { email, password, name: name.trim() },
                metadata,
                platform: Platform.OS
            },
            serverE2E_PublicKey,
            uglify,
            extraHeaders
        });

        const data = await buildFetchResult(await fetch(_customSignup(projectUrl, uglify), reqBuilder), uglify);

        const r = uglify ? await deserializeE2E(data, serverE2E_PublicKey, privateKey) : data;

        revokeAuthIntance(builder, thisAuthStore);
        injectFreshToken(builder, r.result);

        resolve({
            user: parseToken(r.result.token),
            token: r.result.token,
            refreshToken: r.result.refreshToken,
            isNewUser: !!r.result.isNewUser
        });
    } catch (e) {
        reject(simplifyCaughtError(e).simpleError);
    }
});

const purgeCache = (url, isMain) => {
    [
        isMain ? 'EmulatedAuth' : undefined,
        'AuthStore',
        'PendingWrites'
    ].forEach(e => {
        if (e && CacheStore[e]?.[url]) delete CacheStore[e][url];
    });
    triggerAuthToken(url);
};

const clearCacheForSignout = (builder, disposeEmulated) => {
    const { projectUrl } = builder;

    purgeCache(projectUrl, true);
    if (disposeEmulated) getEmulatedLinks(projectUrl).forEach(e => purgeCache(e));

    clearInterval(Scoped.TokenRefreshTimer[projectUrl]);
    initTokenRefresher({ config: builder });
};

export const doSignOut = async (builder) => {
    if (!Scoped.IsStoreReady) await awaitStore();
    const emulatedURL = CacheStore.EmulatedAuth[builder.projectUrl];
    const thisAuthStore = emulatedURL ? undefined : basicClone(CacheStore.AuthStore[builder.projectUrl]);

    clearCacheForSignout(builder, !emulatedURL);
    updateCacheStore(['AuthStore', 'EmulatedAuth']);
    if (emulatedURL) return;

    await revokeAuthIntance(builder, thisAuthStore);
};

export const revokeAuthIntance = async (builder, authStore) => {
    const { projectUrl, serverE2E_PublicKey, uglify, extraHeaders } = builder;
    const { token, refreshToken: r_token } = { ...authStore };

    if (!r_token || CacheStore.EmulatedAuth[projectUrl]) return;
    const nodeId = `${Math.random()}`;

    CacheStore.PendingAuthPurge[nodeId] = {
        auth: { token, refreshToken: r_token },
        data: { projectUrl, serverE2E_PublicKey, uglify, extraHeaders }
    };
    await purgePendingToken(nodeId);
};

export const purgePendingToken = async (nodeId) => {
    const {
        auth: { token, refreshToken: r_token },
        data: { projectUrl, serverE2E_PublicKey, uglify, extraHeaders }
    } = CacheStore.PendingAuthPurge[nodeId];

    if (!token) return;
    try {
        await awaitReachableServer(projectUrl).catch(() => null);

        const [reqBuilder] = await buildFetchInterface({
            body: { token, r_token },
            uglify,
            serverE2E_PublicKey,
            extraHeaders
        });

        await buildFetchResult(await fetch(_signOut(projectUrl, uglify), reqBuilder), uglify);
    } catch (e) {
        throw simplifyCaughtError(e).simpleError;
    } finally {
        delete CacheStore.PendingAuthPurge[nodeId];
        updateCacheStore(['PendingAuthPurge']);
    }
};

const doGoogleSignin = (builder, token, metadata) => doProviderSignin(builder, token, metadata, _googleSignin);
const doAppleSignin = (builder, token, metadata) => doProviderSignin(builder, token, metadata, _appleSignin);

const doProviderSignin = (builder, token, metadata, endpointer) => new Promise(async (resolve, reject) => {
    const { projectUrl, serverE2E_PublicKey, uglify, extraHeaders } = builder;

    try {
        ensureNotDestroyed(projectUrl);

        await awaitStore();
        const thisAuthStore = basicClone(CacheStore.AuthStore[projectUrl]);

        const [reqBuilder, [privateKey]] = await buildFetchInterface({
            body: { token, metadata, platform: Platform.OS },
            uglify,
            serverE2E_PublicKey,
            extraHeaders
        });

        const data = await buildFetchResult(await fetch(endpointer(projectUrl, uglify), reqBuilder), uglify);

        const f = uglify ? await deserializeE2E(data, serverE2E_PublicKey, privateKey) : data;

        revokeAuthIntance(builder, thisAuthStore);
        injectFreshToken(builder, f.result);

        resolve({
            user: parseToken(f.result.token),
            token: f.result.token,
            refreshToken: f.result.refreshToken,
            isNewUser: f.result.isNewUser
        });
    } catch (e) {
        reject(simplifyCaughtError(e).simpleError);
    }
});