import { encodeBinary } from './peripherals';

const EngineApiBase = (baseApi, ugly, path) =>
    ugly ? `${baseApi}/e2e/${encodeBinary(path)}` : `${baseApi}/${path}`;

const apis = {
    _areYouOk: (baseApi) => `${baseApi}/_areYouOk`,
    // auth
    email_signin: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'email-signin'),
    email_signup: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'email-signup'),
    google_signin: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'google-signin'),
    apple_signin: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'apple-signin'),
    sign_out: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'sign-out'),
    refresh_auth_token: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'refresh-token'),
    upgrade_auth_token: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'upgrade-token'),
    listen_user_verification: (ugly) => ugly ? encodeBinary(apis.listen_user_verification()) : 'listen-user-verification',
    // storage
    upload_file: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'upload-file'),
    delete_file: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'delete-file'),
    delete_folder: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'delete-folder'),
    staticStorage: (baseApi) => `${baseApi}/storage`,
    // document
    read_document: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'read-document'),
    query_collection: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'query-collection'),
    document_count: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'document-count'),
    write_document: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'write-document'),
    write_map_document: (baseApi, ugly) => EngineApiBase(baseApi, ugly, 'write-map-document'),
    listen_collection: (ugly) => ugly ? encodeBinary(apis.listen_collection()) : 'listen-collection',
    listen_document: (ugly) => ugly ? encodeBinary(apis.listen_document()) : 'listen-document',
    start_disconnect_write_task: (ugly) => ugly ? encodeBinary(apis.start_disconnect_write_task()) : 'start-disconnect-write-task',
    cancel_disconnect_write_task: (ugly) => ugly ? encodeBinary(apis.cancel_disconnect_write_task()) : 'cancel-disconnect-write-task'
};

export default { ...apis };