// vite-plugin-electron will terminate the entire Vite task immediately when the Electron child process exits.
// The development environment is now managed by a resident supervisor as a direct child process of the plugin; true Electron.
// Can be replaced by hot building or exit unexpectedly without taking the Desktop watcher along.
// The plugin will directly pass the default export to spawn; Windows cannot execute .mjs, so it is uniformly handled by
// The current Node runtime starts the supervisor, with the script path passed as the first argument by Vite.
export default process.execPath;
