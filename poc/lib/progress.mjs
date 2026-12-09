/**
 * Progress output: each line starts with the time since the run started.
 */
const start = Date.now();

export function elapsed() {
    const seconds = Math.round((Date.now() - start) / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export const log = (message) => console.log(`[${elapsed()}] ${message}`);
