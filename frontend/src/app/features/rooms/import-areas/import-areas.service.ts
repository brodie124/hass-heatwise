import { Injectable, inject } from '@angular/core';
import { BottomSheetService } from '../../../shared/ui';
import { IMPORT_SHEET_TITLE_ID, ImportAreasSheetComponent } from './import-areas-sheet.component';

// Opens the "Import from areas" sheet from S-06 and from the S-08 "No rooms" state. Resolves with the number of rooms
// created (0 when the sheet was dismissed first).
@Injectable({ providedIn: 'root' })
export class ImportAreasService {
  private readonly _sheets = inject(BottomSheetService);

  public async openAsync(): Promise<number> {
    const ref = this._sheets.open<ImportAreasSheetComponent, number>(ImportAreasSheetComponent, {
      ariaLabelledBy: IMPORT_SHEET_TITLE_ID,
    });
    return (await this._sheets.closedAsync(ref)) ?? 0;
  }
}
