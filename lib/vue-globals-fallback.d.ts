// Fallback global Vue / uni-app x auto-imports when HBuilderX official
// @vue/global.d.ts is not available. Loaded only when local fallback types
// are used, so it never conflicts with the official declarations.

declare function ref<T>(value: T): { value: T };
declare function ref<T = any>(): { value: T | undefined };
declare function shallowRef<T>(value: T): { value: T };
declare function reactive<T extends object>(target: T): T;
declare function computed<T>(getter: () => T): { readonly value: T };
declare function computed<T>(options: { get: () => T; set?: (v: T) => void }): { value: T };
declare function watch(source: any, callback: (...args: any[]) => void, options?: any): () => void;
declare function watchEffect(effect: () => void, options?: any): () => void;
declare function unref<T>(value: T | { value: T }): T;
declare function toRef<T>(obj: any, key: string): { value: T };
declare function toRefs<T extends object>(obj: T): T;
declare function nextTick(): Promise<void>;
declare function getCurrentInstance(): any;
declare function provide(key: any, value: any): void;
declare function inject<T = any>(key: any, defaultValue?: T): T;
declare function defineComponent(options: any): any;

declare function onLoad(callback: (options?: Record<string, any>) => void): void;
declare function onShow(callback: () => void): void;
declare function onHide(callback: () => void): void;
declare function onReady(callback: () => void): void;
declare function onUnload(callback: () => void): void;
declare function onMounted(callback: () => void): void;
declare function onUnmounted(callback: () => void): void;
declare function onBeforeUnmount(callback: () => void): void;
