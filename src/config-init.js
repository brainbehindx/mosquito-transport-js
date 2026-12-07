import { parseToken, listenScreenVisible } from "./helpers/peripherals";
import { awaitStore, checkAreYouOk } from "./helpers/utils";
import { CacheStore, Scoped } from "./helpers/variables";
import { trySendPendingWrite } from "./products/database/index.js";
import { ServerReachableListener } from "./helpers/listeners";
import { initTokenRefresher, listenToken, triggerAuthToken } from "./products/auth/accessor";
import { io } from "socket.io-client";
import sendMessage from "./helpers/broadcaster";
import { Buffer } from 'buffer';
import { basicClone } from './helpers/basic_clone';
import { initDestruction } from "./helpers/destruction.js";
import { validateMTConfig } from "./config-validator.js";

export const zb_init = (config, that) => {
    validateMTConfig(config, that);
    that.config = {
        ...config,
        dbName: config.dbName || '',
        dbUrl: config.dbUrl || '',
        serverE2E_PublicKey:
            config.serverE2E_PublicKey &&
            new Uint8Array(Buffer.from(config.serverE2E_PublicKey, 'base64')),
        maxRetries: config.maxRetries || 3,
        uglify: config.enableE2E_Encryption
    };
    const { projectUrl, extraHeaders } = that.config;

    that.config.secureUrl = projectUrl.startsWith('https');
    that.config.baseUrl = projectUrl.split('://')[1];
    that.config.wsPrefix = that.config.secureUrl ? 'wss' : 'ws';

    if (!Scoped.ReleaseCacheData)
        throw new Error(`initializeCache must be called before creating any ${that.constructor.name} instance`);

    if (!Scoped.InitializedProject[projectUrl]) {
        Scoped.InitializedProject[projectUrl] = basicClone(that.config);
        triggerAuthToken(projectUrl);
        initTokenRefresher({ config: that.config, forceRefresh: true });

        let isConnected, recentToken, cleanedUp;

        const socket =
            io(`${that.config.wsPrefix}://${that.config.baseUrl}`, {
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
            that.auth().signOut();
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

            setConnected();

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