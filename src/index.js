import { parseToken } from "./helpers/peripherals";
import { awaitStore, checkAreYouOk, listenReachableServer, releaseCacheStore } from "./helpers/utils";
import { CacheStore, PACKAGES, Scoped } from "./helpers/variables";
import { MTCollection, batchWrite, onCollectionConnect } from "./products/database/index.js";
import { MTStorage } from "./products/storage";
import { TIMESTAMP, DOCUMENT_EXTRACTION, FIND_GEO_JSON, GEO_JSON, TIMESTAMP_OFFSET } from "./products/database/types";
import { mfetch } from "./products/http_callable";
import { AUTH_PROVIDER_ID } from "./helpers/values";
import MTAuth, { purgePendingToken } from './products/auth';
import { destroyInstance } from "./helpers/destruction.js";
import { DoNotEncrypt, getSocketCore } from "./products/socket/index.js";
import { ConfigValidator, validateReleaseCacheProp } from "./config-validator.js";
import { zb_init } from "./config-init.js";

class RNMT {
    constructor(config) {
        zb_init(config, this);
    }

    static initializeCache(prop) {
        if (Scoped.ReleaseCacheData) throw new Error(`calling ${this.name}() multiple times is prohibited`);
        validateReleaseCacheProp({ ...prop });
        Scoped.ReleaseCacheData = { ...prop };
        releaseCacheStore({ ...prop });
        // purge residue tokens
        awaitStore().then(() => {
            Object.keys(CacheStore.PendingAuthPurge)
                .forEach(k => {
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
    getSocket = (configOpts) => getSocketCore(configOpts, this.config)
};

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

export default RNMT;