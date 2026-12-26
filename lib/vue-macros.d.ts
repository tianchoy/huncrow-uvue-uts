// Vue 3 <script setup> compiler macros (available without explicit import).
declare function defineProps<T = Record<string, any>>(): T;
declare function withDefaults<T, D extends Record<string, any>>(props: T, defaults: D): T;
declare function defineEmits<T = (...args: any[]) => void>(): T;
declare function defineExpose(exposed?: any): void;
declare function defineOptions(options?: Record<string, any>): void;
declare function defineSlots<T = Record<string, any>>(): T;
declare function defineModel<T = any>(name?: string, options?: any): { value: T };

// Event variable available in template event handlers.
declare const $event: any;
