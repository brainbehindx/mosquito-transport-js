
const TaskList = new Map();

export const initDestruction = (projectUrl, callback) => {
    if (TaskList.has(projectUrl))
        throw new Error(`cannot initialize multiple destruction of projectUrl=${projectUrl}`);

    TaskList.set(projectUrl, {
        remove: callback,
        list: new Map()
    });
}

export const pushDestroyableTask = (projectUrl, callback) => {
    try {
        ensureNotDestroyed(projectUrl);
    } catch (error) {
        callback();
        throw error;
    }

    const ref = {};

    TaskList.get(projectUrl).list.set(ref, callback);

    return () => {
        TaskList.get(projectUrl)?.list?.delete?.(ref);
    }
}

export const ensureNotDestroyed = (projectUrl) => {
    if (!TaskList.has(projectUrl))
        throw new Error(`This instance (${projectUrl}) has not been initialized or has been destroyed internally`);
}

export const destroyInstance = (projectUrl) => {
    const tasks = TaskList.get(projectUrl);

    if (tasks) {
        tasks.list.forEach(v => {
            v();
        });
        tasks.list.clear();
        tasks.remove();
    }

    return TaskList.delete(projectUrl);
}