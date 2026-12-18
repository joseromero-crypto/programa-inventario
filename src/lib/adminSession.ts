// The admin PIN typed to enter Administración. Only in memory: gone on reload and on going back to the
// hubs. The server still checks it on every upload.
let pin: string | null = null;

export const adminPin = (): string | null => pin;
export const setAdminPin = (value: string): void => void (pin = value);
export const clearAdminPin = (): void => void (pin = null);
