import EngineApi from "../../helpers/engine_api";
import { deserializeE2E } from "../../helpers/peripherals";
import { getJWTToken } from "../../helpers/variables";
import { awaitReachableServer, buildFetchInterface, buildFetchResult } from "../../helpers/utils";
import { awaitRefreshToken } from "../auth/accessor";
import { simplifyCaughtError } from "simplify-error";
import { ensureNotDestroyed } from "../../helpers/destruction"
import { Buffer } from "buffer";

export class MTStorage {
    constructor(config) {
        this.builder = { ...config };
    }

    uploadFile = (file, destination, options) => {
        const { createHash, awaitServer, onProgress, disableAuth } = options || {};
        let hasFinished = false;
        let hasCancelled = false;
        let thisComplete;

        const promise =
            new Promise((resolve, reject) => {
                thisComplete = (err, url) => {
                    if (hasFinished) return;
                    hasFinished = true;
                    if (url) {
                        resolve(url);
                    } else reject(err);
                }
            });

        promise.abort = () => {
            if (hasCancelled) return;
            hasCancelled = true;
            if (!xhr?.OPENED)
                thisComplete(new Error('operation was aborted'));
            xhr.abort();
        }

        let fileStream, buffer;

        if (Buffer.isBuffer(file) || file instanceof Uint8Array || file instanceof ArrayBuffer) {
            buffer = file;
        } else if ((file instanceof File) || (file instanceof Blob)) {
            fileStream = file;
        } else if (typeof file === 'string') {
            buffer = Buffer.from(file.replace(/^data:\w+\/\w+;base64,/, ''), 'base64');
        } else {
            thisComplete?.({
                error: 'file_path_invalid',
                message: `uploadFile() first argument must either be a blob, buffer or base64 string`
            });
            return promise;
        }
        destination = destination?.trim?.();

        try {
            validateDestination(destination);
        } catch (error) {
            thisComplete?.({ error: 'destination_invalid', message: error });
            return promise;
        }

        const { projectUrl, uglify, extraHeaders } = this.builder;
        const xhr = new XMLHttpRequest();

        (async () => {
            const thisProjectUrl = options?.projectUrl || projectUrl;

            if (awaitServer)
                await awaitReachableServer(projectUrl)
                    .catch(e => {
                        thisComplete(e);
                    });
            await awaitRefreshToken(projectUrl)
                .catch(e => {
                    thisComplete(e);
                });

            if (hasCancelled || hasFinished) return;

            const mtoken = !disableAuth && getJWTToken(projectUrl);

            xhr.open('POST', EngineApi.upload_file(thisProjectUrl, uglify), true);
            xhr.upload.addEventListener('progress', e => {
                onProgress?.({ sentBytes: e.loaded, totalBytes: e.total });
            });
            xhr.addEventListener('load', () => {
                if (hasFinished) return;
                try {
                    const result = JSON.parse(xhr.responseText);
                    if (result.status === 'success' && result.downloadUrl) {
                        thisComplete?.(undefined, result.downloadUrl);
                    } else throw (result.simpleError || { error: 'unexpected_error', message: `An unexpected error occurred` });
                } catch (e) {
                    thisComplete?.(e);
                }
            });
            xhr.addEventListener('error', () => {
                if (hasFinished) return;
                thisComplete?.({ error: 'unexpected_error', message: 'An unexpected error occurred' });
            });
            xhr.addEventListener('abort', () => {
                if (hasFinished) return;
                thisComplete?.({ error: 'upload_aborted', message: 'The upload process was aborted' });
            });

            Object.entries(extraHeaders || {}).forEach(([k, v]) => {
                xhr.setRequestHeader(k, v);
            });

            xhr.setRequestHeader('Content-Type', 'buffer/upload');
            if (mtoken) xhr.setRequestHeader('MToken', mtoken);
            if (createHash) xhr.setRequestHeader('hash-upload', 'yes');
            xhr.setRequestHeader('Mosquito-Destination', destination);
            xhr.withCredentials = false;
            xhr.send(fileStream || buffer);
        })();

        return promise;
    }

    deleteFile = (path, options) => deleteContent(this.builder, path, options);
    deleteFolder = (path, options) => deleteContent(this.builder, path, options, true);
}

const { delete_file, delete_folder } = EngineApi;

const deleteContent = async (builder, path, options, isFolder) => {
    const { projectUrl, uglify, extraHeaders, serverE2E_PublicKey } = builder;

    ensureNotDestroyed(projectUrl);

    try {
        const [reqBuilder, [privateKey]] = await buildFetchInterface({
            method: 'DELETE',
            authToken: getJWTToken(projectUrl),
            body: { path },
            extraHeaders,
            serverE2E_PublicKey,
            uglify
        });
        const thisProjectUrl = options?.projectUrl || projectUrl;

        const res = await fetch((isFolder ? delete_folder : delete_file)(thisProjectUrl, uglify), reqBuilder);
        const data = await buildFetchResult(res, uglify);
        const result = uglify ? await deserializeE2E(data, serverE2E_PublicKey, privateKey) : data;

        if (result.status !== 'success') throw 'operation not successful';
    } catch (e) {
        throw simplifyCaughtError(e).simpleError;
    }
};

const validateDestination = (t = '') => {
    if (typeof t !== 'string' || !t.trim()) throw new Error('path must be a non-empty string');
    if (t.startsWith(' ') || t.endsWith(' ')) throw new Error('path must be trimmed');
    if (t.startsWith('./') || t.startsWith('../')) throw new Error('path must be absolute');
    if (t.endsWith('/')) throw new Error('path must not end with "/"');
    if ('?'.split('').some(v => t.includes(v))) throw new Error(`path must not contain ?`);

    t = t.trim();
    let l = '';

    t.split('').forEach(e => {
        if (e === '/' && l === '/') throw new Error('invalid destination path, "/" cannot be duplicated side by side');
        l = e;
    });
};