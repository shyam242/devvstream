export let serverNow: () => Date = () => new Date();
export const setServerNow = (fn: () => Date) => { serverNow = fn; };
