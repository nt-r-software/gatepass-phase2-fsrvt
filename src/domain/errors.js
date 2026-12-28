// Framework-free outcomes. Adapters translate `code` to their own protocol.
export class DomainError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
