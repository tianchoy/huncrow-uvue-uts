// Fallback Vue 3 composition API module types when HBuilderX @vue types are absent.
// Exposed as a regular module resolved for 'vue' and '@vue/runtime-core'.
export interface Ref<T = any> {
  value: T;
}
export function ref<T = any>(value?: T): Ref<T>;
export function reactive<T extends object = any>(target: T): T;
export function computed<T = any>(getter: () => T): Ref<T>;
export function watch(source: any, cb: (...args: any[]) => void, options?: any): () => void;
export function watchEffect(effect: () => void): () => void;
export function nextTick(fn?: () => void): Promise<void>;
export function onMounted(cb: () => void): void;
export function onUnmounted(cb: () => void): void;
export function onUpdated(cb: () => void): void;
export function onBeforeMount(cb: () => void): void;
export function onBeforeUnmount(cb: () => void): void;
export function getCurrentInstance(): any;
export function toRefs<T extends object>(obj: T): { [K in keyof T]: Ref<T[K]> };
export function defineComponent(options: any): any;
export default function defineComponentDefault(options: any): any;
