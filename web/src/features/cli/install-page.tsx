import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { CopyValueButton } from '@/components/copy-value-button';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cliInstallCommand, skillInstallCommand } from '@/lib/cli-commands';
import { resolveGuideReturnPath } from './navigation';

function Command({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex items-start gap-1 border">
      <pre className="min-w-0 flex-1 overflow-x-auto p-4 font-mono text-sm">{value}</pre>
      <CopyValueButton value={value} label={label} />
    </div>
  );
}

function GuideLink({ href, children }: { href: string; children: string }) {
  return (
    <a className="text-primary underline" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

const PROFILE = 'agent';

export function CliInstallPage() {
  const { t } = useTranslation('cli');
  const location = useLocation();
  const returnPath = resolveGuideReturnPath(location.state);
  const origin = window.location.origin;
  const command = cliInstallCommand(origin);
  const skillCommand = skillInstallCommand(origin);
  const agentPrompt = t('agentPrompt', { profile: PROFILE });
  return (
    <Page
      header={
        <PageHeader
          title={t('installTitle')}
          description={t('pageDescription')}
          actions={
            <Button asChild variant="outline">
              <Link to={returnPath} replace>
                {t('backToApp')}
              </Link>
            </Button>
          }
        />
      }
    >
      <Tabs defaultValue="installation" className="gap-4">
        <TabsList className="h-auto w-full flex-wrap justify-start">
          <TabsTrigger value="installation">{t('tabInstall')}</TabsTrigger>
          <TabsTrigger value="user-auth">{t('tabUserAuth')}</TabsTrigger>
          <TabsTrigger value="agent-auth">{t('tabAgentAuth')}</TabsTrigger>
          <TabsTrigger value="agent-skill">{t('tabSkill')}</TabsTrigger>
        </TabsList>
        <TabsContent value="installation" className="space-y-4">
          <ol className="list-decimal space-y-4 pl-5">
            <li className="space-y-2">
              <p>{t('stepInstall')}</p>
              <Command value={command} label={t('copyInstall')} />
            </li>
            <li className="space-y-2">
              <p>{t('stepDownload')}</p>
              <Button asChild>
                <a href="/cli/prismage-cli.tgz">{t('download')}</a>
              </Button>
            </li>
          </ol>
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>{t('requirements')}</li>
            <li>{t('installUpdate')}</li>
            <li>
              <GuideLink href="/cli/INSTALL.html">{t('fullGuide')}</GuideLink>
            </li>
            <li>
              <GuideLink href="/cli/INSTALL.md">{t('fullGuideAgent')}</GuideLink>
            </li>
          </ul>
        </TabsContent>
        <TabsContent value="user-auth" className="space-y-4">
          <ol className="list-decimal space-y-4 pl-5">
            <li className="space-y-2">
              <p>
                <strong>{t('loginReadTitle')}</strong> {t('loginReadHint')}
              </p>
              <Command value={`prismage login --url ${origin}`} label={t('copyLoginRead')} />
            </li>
            <li className="space-y-2">
              <p>
                <strong>{t('loginWriteTitle')}</strong>
              </p>
              <p role="note" className="text-sm font-medium text-destructive">
                {t('loginWriteWarning')}
              </p>
              <Command
                value={`prismage login --url ${origin} --scope write --days 30`}
                label={t('copyLoginWrite')}
              />
            </li>
            <li>
              <p>{t('firstLogin')}</p>
            </li>
            <li className="space-y-2">
              <p>{t('testIntro')}</p>
              <Command value="prismage projects list" label={t('copyTest')} />
            </li>
          </ol>
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>{t('loginTokenExpiry')}</li>
            <li>{t('loginTokenManage')}</li>
          </ul>
        </TabsContent>
        <TabsContent value="agent-auth" className="space-y-4">
          <p role="note" className="text-sm font-medium text-destructive">
            {t('agentOperatorNote')}
          </p>
          <ol className="list-decimal space-y-4 pl-5">
            <li>
              <p>{t('agentIntro')}</p>
            </li>
            <li>
              <p>{t('agentProfileHint', { profile: PROFILE })}</p>
            </li>
            <li className="space-y-2">
              <p>{t('agentLoginHint')}</p>
              <Command
                value={`prismage --profile ${PROFILE} login --url ${origin} --with-token`}
                label={t('copyAgentLogin')}
              />
            </li>
            <li className="space-y-2">
              <p>{t('agentPromptHint', { profile: PROFILE })}</p>
              <Command value={agentPrompt} label={t('copyAgentPrompt')} />
            </li>
          </ol>
          <Collapsible className="space-y-2">
            <CollapsibleTrigger asChild>
              <Button variant="outline">{t('agentDetailsTitle')}</Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3">
              <p className="text-sm">{t('agentVerifyHint')}</p>
              <Command
                value="prismage --profile agent whoami --json"
                label={t('copyAgentVerify')}
              />
              <p className="text-sm">{t('agentReadHint')}</p>
              <Command
                value="prismage --profile agent projects list --json"
                label={t('copyAgentRead')}
              />
              <ul className="list-disc space-y-2 pl-5 text-sm">
                <li>{t('agentReadScope')}</li>
                <li>{t('agentWriteScope')}</li>
                <li>{t('agentTokenExpiry')}</li>
                <li>{t('agentRevoke')}</li>
                <li>{t('agentHeadless')}</li>
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </TabsContent>
        <TabsContent value="agent-skill" className="space-y-4">
          <ol className="list-decimal space-y-4 pl-5">
            <li className="space-y-2">
              <p>{t('skillIntro')}</p>
              <Command value={skillCommand} label={t('copySkill')} />
            </li>
            <li>
              <p>{t('skillUsage')}</p>
            </li>
            <li className="space-y-2">
              <Command value={t('skillPrompt')} label={t('copyPrompt')} />
            </li>
          </ol>
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>{t('skillOthers')}</li>
            <li>{t('skillHandover')}</li>
          </ul>
        </TabsContent>
      </Tabs>
    </Page>
  );
}
