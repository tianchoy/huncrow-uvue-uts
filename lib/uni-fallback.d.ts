// Fallback uni-app API declarations when @dcloudio/uni-app-x types are absent.
declare interface UniShowToastOptions {
  title: string;
  icon?: 'success' | 'error' | 'fail' | 'exception' | 'loading' | 'none' | string;
  duration?: number;
  mask?: boolean;
  position?: string;
  image?: string;
}
declare interface UniShowModalOptions {
  title?: string;
  content?: string;
  showCancel?: boolean;
  cancelText?: string;
  cancelColor?: string;
  confirmText?: string;
  confirmColor?: string;
  success?: (res: { confirm: boolean; cancel: boolean }) => void;
}
declare interface UniApi {
  showToast(options: UniShowToastOptions): any;
  hideToast(): any;
  showLoading(options: { title?: string; mask?: boolean }): any;
  hideLoading(): any;
  showModal(options: UniShowModalOptions): any;
  showActionSheet(options: { itemList: string[]; success?: (res: { tapIndex: number }) => void }): any;
  navigateTo(options: { url: string; animationType?: string; animationDuration?: number; success?: (res: any) => void; fail?: (err: any) => void }): any;
  navigateBack(options?: { delta?: number }): any;
  redirectTo(options: { url: string }): any;
  reLaunch(options: { url: string }): any;
  switchTab(options: { url: string }): any;
  request(options: { url: string; method?: string; data?: any; header?: any; timeout?: number; success?: (res: any) => void; fail?: (err: any) => void; complete?: (res: any) => void }): any;
  setStorageSync(key: string, data: any): void;
  getStorageSync(key: string): any;
  removeStorageSync(key: string): void;
  clearStorageSync(): void;
  getSystemInfoSync(): Record<string, any>;
  setClipboardData(options: { data: string; success?: () => void }): any;
  vibrateShort(options?: any): any;
  onNetworkStatusChange(callback: (res: any) => void): void;
}

declare const uni: UniApi;

declare function onLoad(callback: (query?: Record<string, any> | any) => void): void;
declare function onShow(callback: () => void): void;
declare function onReady(callback: () => void): void;
declare function onHide(callback: () => void): void;
declare function onUnload(callback: () => void): void;
declare function onBackPress(callback: (options?: any) => boolean | void | any): void;
declare function onReachBottom(callback: () => void): void;
declare function onPullDownRefresh(callback: () => void): void;
declare function onPageScroll(callback: (options: { scrollTop: number }) => void): void;

declare const UTSAndroid: any;
declare const UTSiOS: any;
declare const UTSHarmony: any;
