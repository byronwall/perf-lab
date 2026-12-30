/** Each source file is read and parsed once, for the types and for the lines of the variables. */
import ts from 'typescript';

const parsed = new Map<string, ts.SourceFile | undefined>();

/** A host that keeps what it parsed. `check` runs before each new file, and can stop the reading. */
export function hostOf(options: ts.CompilerOptions, check = () => {}) {
  const host = ts.createCompilerHost(options, true), read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, language, ...more) => { if (!parsed.has(file)) { check(); parsed.set(file, read(file, language, ...more)); } return parsed.get(file); };
  return host;
}
