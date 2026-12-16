// Keymaster expects a global Buffer; browsers have none.
import { Buffer } from 'buffer';

(window as any).Buffer = (window as any).Buffer || Buffer;
