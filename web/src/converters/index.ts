import { registerImageConverters } from './image';
import { registerSvgConverters } from './svg';
import { registerHeicConverters } from './heic';
import { registerMediaConverters } from './media';
import { registerPdfConverters } from './pdf';
import { registerArchiveConverters } from './archive';
import { registerTextConverters } from './text';
import { registerRepairConverters } from './repair';

export function registerBuiltinConverters(): void {
  registerImageConverters();
  registerSvgConverters();
  registerHeicConverters();
  registerMediaConverters();
  registerPdfConverters();
  registerArchiveConverters();
  registerTextConverters();
  registerRepairConverters();
}
