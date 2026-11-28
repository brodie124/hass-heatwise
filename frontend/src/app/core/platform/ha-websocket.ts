import { InjectionToken } from '@angular/core';
import { createConnection, getAuth } from 'home-assistant-js-websocket';

// The two library entry points the app calls, behind tokens so tests substitute mocks of
// home-assistant-js-websocket (the backend WebSocket API is built in a later wave).
export const GET_AUTH = new InjectionToken<typeof getAuth>('hw.get-auth', {
  providedIn: 'root',
  factory: () => getAuth,
});

export const CREATE_CONNECTION = new InjectionToken<typeof createConnection>('hw.create-connection', {
  providedIn: 'root',
  factory: () => createConnection,
});
