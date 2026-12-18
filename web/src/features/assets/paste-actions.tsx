import type { UploadSettings } from 'shared';
import { Separator } from '@/components/ui/separator';
import { PasteImageDialog } from './paste-image-dialog';
import { PasteTextDialog } from './paste-text-dialog';

/** The two paste buttons of the Assets toolbar, followed by the divider before the link buttons. */
export function PasteActions(props: {
  projectId: string;
  settings: UploadSettings;
  taskId?: string;
}) {
  return (
    <>
      <PasteTextDialog {...props} />
      <PasteImageDialog {...props} />
      <Separator orientation="vertical" className="mx-1 hidden h-6 sm:block" />
    </>
  );
}
