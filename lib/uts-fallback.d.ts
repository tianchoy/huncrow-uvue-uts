// Fallback UTS runtime type declarations used when HBuilderX uts-types are absent.
declare interface UTSJSONObject {
  get(key: string): any;
  set(key: string, value: any): void;
  getAny(key: string): any;
  getString(key: string): string | null;
  getNumber(key: string): number | null;
  getBoolean(key: string): boolean | null;
  getJSON(key: string): UTSJSONObject | null;
  getArray(key: string): any[] | null;
  keys(): string[];
  toMap(): Map<string, any>;
  toJSON(): any;
}

declare var UTSJSONObject: {
  prototype: UTSJSONObject;
  new (value?: any): UTSJSONObject;
  new (jsonObject: Map<string, any>): UTSJSONObject;
};

declare function getApp<T = any>(): T;
declare function getCurrentPages(): any[];
