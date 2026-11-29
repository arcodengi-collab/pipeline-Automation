declare module "node:sqlite" {
  export type SqliteParameter = string | number | bigint | null | Uint8Array;

  export interface StatementResultingChanges {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  }

  export class StatementSync {
    public run(...params: SqliteParameter[]): StatementResultingChanges;
    public get(...params: SqliteParameter[]): Record<string, unknown> | undefined;
    public all(...params: SqliteParameter[]): Array<Record<string, unknown>>;
  }

  export class DatabaseSync {
    public constructor(location: string, options?: { readonly open?: boolean; readonly readOnly?: boolean });
    public exec(sql: string): void;
    public prepare(sql: string): StatementSync;
    public close(): void;
  }
}

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: "sha256"): Hash;
}

declare module "node:fs" {
  export function copyFileSync(src: string, dest: string): void;
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: { readonly recursive?: boolean }): void;
  export function readFileSync(path: string): Uint8Array;
  export function rmSync(path: string, options?: { readonly force?: boolean; readonly recursive?: boolean }): void;
}

declare module "node:path" {
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}

declare module "node:os" {
  export function tmpdir(): string;
}
