import { useMutation } from '@tanstack/react-query';
import type { UploadSettings } from 'shared';
import { ApiClientError } from '@/lib/api';
import { useRefreshAssets } from './use-assets';
import { isUploadable, uploadAsset } from './upload-utils';

/** Uploads a file made in a paste dialog through the standard flow, owned by the task if given. */
export function usePasteSave(
  projectId: string,
  settings: UploadSettings,
  taskId: string | undefined,
  onSaved: () => void,
) {
  const refresh = useRefreshAssets();
  return useMutation({
    mutationFn: (file: File) => {
      if (!isUploadable(file, settings)) throw new ApiClientError('VALIDATION_ERROR', 400);
      return uploadAsset(projectId, file, settings, undefined, taskId);
    },
    onSuccess: () => {
      refresh();
      onSaved();
    },
  });
}
