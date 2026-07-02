import { join } from 'path';
import { homedir } from 'os';

export const NINE_ROUTER_DATA_DIR = process.platform === 'win32'
  ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), '9router')
  : join(homedir(), '.9router');

export const NINE_ROUTER_DB_PATH = join(NINE_ROUTER_DATA_DIR, 'db', 'data.sqlite');
export const NINE_ROUTER_API_BASE = 'http://localhost:20128';
