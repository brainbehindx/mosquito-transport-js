
export const Scoped = {
    serverTimeOffset: undefined,
    AnyProcessIte: 0,
    IS_CONNECTED: {},
    AreYouOkPromise: {},
    IS_SCREEN_FOCUSED: undefined,
    InitializedProject: {},
    ReleaseCacheData: undefined,
    PrevParsedAuth: {},
    IsStoreReady: false,
    TokenRefreshTimer: {},
    TokenRefreshProcess: {},
    TokenTimestamping: {},
    InitiatedForcedToken: {},
    PendingFetchCollective: {},
    PendingDbReadCollective: {},
    ActiveDatabaseListeners: {},
    OutgoingWrites: {},
    broadcastedWrites: {},
    dispatchingWritesPromise: {},
    /**
     * @type {{[key: string]: { promise: Promise<IDBDatabase> | undefined, ite: number, endPromise: Promise<void> | undefined }}}
     */
    chainedDbOperator: {},
    linearDbOpenProcess: {}
};

export const CacheStore = {
    DatabaseStore: {},
    DatabaseCountResult: {},
    DatabaseStats: {
        /**
         * @type {{[projectUrl: string]: {[dbUrl: string]: {[dbName: string]: {[path: string]: number}}}}}
         */
        database: {},
        /**
         * @type {{[projectUrl: string]: {[dbUrl: string]: {[dbName: string]: {[path: string]: boolean}}}}}
         */
        counters: {},
        /**
         * @type {{[projectUrl: string]: number}}
         */
        fetchers: {},
        _db_size: 0,
        _fetcher_size: 0
    },
    AuthStore: {},
    PendingAuthPurge: {},
    /**
     * [the instance url]: the url been emulated
     */
    EmulatedAuth: {},
    PendingWrites: {},
    FetchedStore: {}
};

export const PACKAGES = {
    tweetnacl: undefined
};

export const getJWTToken = (projectUrl) =>
    CacheStore.AuthStore[projectUrl]?.token;