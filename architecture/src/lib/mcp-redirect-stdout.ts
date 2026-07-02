const stdoutWrite = process.stdout.write.bind(process.stdout);

const _origLog = console.log;
const _origInfo = console.info;
const _origWarn = console.warn;
const _origDebug = console.debug;

console.log = (...args: unknown[]) => { process.stderr.write(args.map(String).join(' ') + '\n'); };
console.info = (...args: unknown[]) => { process.stderr.write(args.map(String).join(' ') + '\n'); };
console.warn = (...args: unknown[]) => { process.stderr.write('[warn] ' + args.map(String).join(' ') + '\n'); };
console.debug = (...args: unknown[]) => { process.stderr.write('[debug] ' + args.map(String).join(' ') + '\n'); };

export { stdoutWrite };
