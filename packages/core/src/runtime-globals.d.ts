// Globals that exist in every runtime core supports (browsers and Node >= 16) but are typed only by the DOM lib.
// Core does not load the DOM lib on purpose, so `window` and `document` stay type errors here.
declare function btoa(data: string): string;
declare function atob(data: string): string;
// WHATWG URL (the parts core uses) and TextEncoder: in every supported browser and in Node >= 10.
declare class URL {
  constructor(url: string, base?: string);
  readonly href: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly username: string;
  readonly password: string;
  readonly port: string;
}
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
