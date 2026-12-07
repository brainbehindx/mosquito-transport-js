import { Validator } from 'guard-object';

export const validateReleaseCacheProp = (prop) => {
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

export const ConfigValidator = {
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

export const validateMTConfig = (config, that) => {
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
