declare module 'split2' {
  export default function split2(): NodeJS.ReadWriteStream;
}

declare module 'yargs/helpers' {
  export function hideBin(argv: string[]): string[];
}

declare module 'yargs/yargs' {
  export default function yargs(argv?: string[]): any;
}
