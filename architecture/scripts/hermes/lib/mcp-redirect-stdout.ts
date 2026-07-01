const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: any, encoding?: any, cb?: any) => {
  return process.stderr.write(chunk, encoding, cb);
}) as typeof process.stdout.write;

export { stdoutWrite };
