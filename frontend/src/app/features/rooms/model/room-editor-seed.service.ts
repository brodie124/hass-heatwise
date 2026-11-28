import { Injectable } from '@angular/core';

// A new-thermostat prompt that continues in the room editor (S-06): the editor opens pre-filled with the
// thermostat as its zone. Carried in memory, never in the URL (NAV-06: no names or entity ids in routes).
export interface RoomEditorSeed {
  suggestionId: string;
  name: string;
  areaId: string | null;
  entityId: string;
}

@Injectable({ providedIn: 'root' })
export class RoomEditorSeedService {
  private _seed: RoomEditorSeed | null = null;

  public set(seed: RoomEditorSeed): void {
    this._seed = seed;
  }

  // The editor takes the seed once when it opens.
  public take(): RoomEditorSeed | null {
    const seed = this._seed;
    this._seed = null;
    return seed;
  }
}
