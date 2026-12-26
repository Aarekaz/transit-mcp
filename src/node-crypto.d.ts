// Only the incremental digest used during large offline transit builds.
// Importing all Node globals conflicts with the Worker request and stream types.
declare module 'node:crypto' {
  interface Hash {
    update(text: string): Hash;
    digest(encoding: 'hex'): string;
  }
  export function createHash(algorithm: 'sha256'): Hash;
}
