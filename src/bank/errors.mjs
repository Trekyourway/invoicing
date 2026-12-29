// Only these fixed codes may reach public CI logs. Never attach a provider message,
// a URL or a value: this repository and its Actions logs are public.
export class BankReaderError extends Error {
  constructor(code){super(code);this.name='BankReaderError';this.code=code;}
}
export const publicCode=error=>error instanceof BankReaderError?error.code:'unexpected_failure';
