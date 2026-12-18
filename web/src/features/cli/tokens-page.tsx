import { FormDialogFooter } from '@/components/form-dialog-footer';
import { useState, type SubmitEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { apiTokensSchema, createdTokenSchema, createTokenSchema, type TokenScope } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { RowActions } from '@/components/row-actions';
import { LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, ApiClientError } from '@/lib/api';
import { formatAge } from '@/lib/age';

/** Own tokens by default; with `agent`, an admin manages that service identity's tokens. */
export function TokensPage({ agent }: { agent?: { id: string; name: string } } = {}) {
  const { t, i18n } = useTranslation(['cli', 'common', 'users']);
  const path = agent ? `/users/${agent.id}/tokens` : '/tokens';
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('read');
  const [days, setDays] = useState(90);
  const tokens = useQuery({
    queryKey: ['tokens', path],
    queryFn: async () => apiTokensSchema.parse(await api(path)),
  });
  const create = useMutation({
    mutationFn: async () => {
      const input = createTokenSchema.safeParse({ name, scope, expiresInDays: days });
      if (!input.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return createdTokenSchema.parse(
        await api(path, { method: 'POST', body: JSON.stringify(input.data) }),
      );
    },
    onSuccess: (data) => {
      setToken(data.token);
      void cache.invalidateQueries({ queryKey: ['tokens', path] });
    },
  });
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api(`${path}/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRevoking(null);
      void cache.invalidateQueries({ queryKey: ['tokens', path] });
    },
  });
  function close(value: boolean) {
    if (create.isPending) return;
    setOpen(value);
    if (!value) {
      setToken(null);
      create.reset();
      setName('');
    }
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    create.mutate();
  }
  async function copyToken(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('tokenCopied'));
    } catch {
      toast.error(t('common:copyFailed'));
    }
  }
  // One format per column: time only where the order within a day matters (last use).
  const day = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  // Columns that stay visible on phones: name, expiry and the actions menu.
  const COLUMNS = [
    ['name', ''],
    ['prefix', 'max-md:hidden'],
    ['scope', 'max-md:hidden'],
    ['createdAt', 'max-md:hidden'],
    ['expiresAt', ''],
    ['lastUsedAt', 'max-md:hidden'],
    ['revokedAt', 'max-md:hidden'],
  ] as const;
  return (
    <section className="flex flex-col gap-4">
      {/* An agent's tokens render inside a dialog, which supplies the heading. */}
      {!agent && <h1 className="text-2xl font-semibold tracking-tight">{t('tokens')}</h1>}
      <Dialog open={open} onOpenChange={close}>
        <DialogTrigger asChild>
          <Button className="self-start">{t('createToken')}</Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('createToken')}</DialogTitle>
          </DialogHeader>
          {token ? (
            <div className="flex flex-col gap-4">
              <p>{t('tokenWarning')}</p>
              <code className="block break-all border p-3 font-mono text-sm">{token}</code>
              <DialogFooter>
                <Button variant="outline" onClick={() => void copyToken(token)}>
                  {t('copyToken')}
                </Button>
                <Button onClick={() => close(false)}>{t('done')}</Button>
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={submit} className="flex flex-col gap-4">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="token-name">{t('name')}</FieldLabel>
                  <Input
                    id="token-name"
                    required
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel>{t('scope')}</FieldLabel>
                  <Select value={scope} onValueChange={(v) => setScope(v as TokenScope)}>
                    <SelectTrigger aria-label={t('scope')} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="read">{t('read')}</SelectItem>
                      <SelectItem value="write">
                        {agent ? t('users:agentWrite') : t('write')}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="token-days">{t('days')}</FieldLabel>
                  <Input
                    id="token-days"
                    type="number"
                    min={1}
                    max={365}
                    required
                    value={days}
                    onChange={(e) => setDays(Number(e.target.value))}
                  />
                </Field>
              </FieldGroup>
              <ApiErrorMessage error={create.error} />
              <FormDialogFooter disabled={create.isPending}>{t('createToken')}</FormDialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <ApiErrorMessage error={tokens.error} />
      {tokens.isPending ? (
        <LoadingState shape="table" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {COLUMNS.map(([key, hide]) => (
                <TableHead key={key} className={hide}>
                  {t(key)}
                </TableHead>
              ))}
              <TableHead className="text-right">
                <span className="sr-only">{t('common:actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.data?.items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="max-w-40 truncate font-medium" title={item.name}>
                  {item.name}
                </TableCell>
                <TableCell className="font-mono max-md:hidden">{item.prefix}</TableCell>
                <TableCell className="max-md:hidden">{t(item.scope)}</TableCell>
                <TableCell className="tabular-nums max-md:hidden">
                  {day.format(new Date(item.createdAt))} {formatAge(new Date(item.createdAt))}
                </TableCell>
                <TableCell className="tabular-nums">
                  {item.expiresAt ? (
                    <>
                      {day.format(new Date(item.expiresAt))} {formatAge(new Date(item.expiresAt))}
                    </>
                  ) : (
                    t('common:empty')
                  )}
                </TableCell>
                <TableCell className="tabular-nums max-md:hidden">
                  {item.lastUsedAt ? (
                    <>
                      {dates.format(new Date(item.lastUsedAt))}{' '}
                      {formatAge(new Date(item.lastUsedAt))}
                    </>
                  ) : (
                    t('common:empty')
                  )}
                </TableCell>
                <TableCell className="tabular-nums max-md:hidden">
                  {item.revokedAt ? (
                    <>
                      {day.format(new Date(item.revokedAt))} {formatAge(new Date(item.revokedAt))}
                    </>
                  ) : (
                    t('common:empty')
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {!item.revokedAt && (
                    <RowActions name={item.name}>
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => {
                          revoke.reset();
                          setRevoking({ id: item.id, name: item.name });
                        }}
                      >
                        {t('revoke')}
                      </DropdownMenuItem>
                    </RowActions>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(next) => !next && setRevoking(null)}
        title={t('revokeTitle', { name: revoking?.name })}
        description={t('confirmRevoke')}
        actionLabel={t('revokeAction')}
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
      />
    </section>
  );
}
