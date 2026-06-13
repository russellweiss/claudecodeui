import { PillBar, Pill } from '../../../../../../shared/view/ui';
import SessionProviderLogo from '../../../../../llm-logo-provider/SessionProviderLogo';
import type { AgentProvider } from '../../../../types/types';
import type { AgentSelectorSectionProps } from '../types';

const AGENT_NAMES: Record<AgentProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  grok: 'Grok',
  agy: 'Agy',
};

export default function AgentSelectorSection({
  agents,
  selectedAgent,
  onSelectAgent,
  agentContextById,
}: AgentSelectorSectionProps) {
  return (
    <div className="flex-shrink-0 border-b border-border px-3 py-2 md:px-4 md:py-3">
      <div className="-mx-1 overflow-x-auto px-1">
        <PillBar className="min-w-max">
          {agents.map((agent) => {
            const dotColor =
              agent === 'claude' ? 'bg-blue-500' :
              agent === 'cursor' ? 'bg-purple-500' :
              agent === 'gemini' ? 'bg-indigo-500' :
              agent === 'opencode' ? 'bg-zinc-500' :
              agent === 'grok' ? 'bg-emerald-500' :
              agent === 'agy' ? 'bg-cyan-500' : 'bg-foreground/60';

            return (
              <Pill
                key={agent}
                isActive={selectedAgent === agent}
                onClick={() => onSelectAgent(agent)}
                className="shrink-0 justify-center"
              >
                <SessionProviderLogo provider={agent} className="h-4 w-4 flex-shrink-0" />
                <span>{AGENT_NAMES[agent]}</span>
                {agentContextById[agent].authStatus.authenticated && (
                  <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${dotColor}`} />
                )}
              </Pill>
            );
          })}
        </PillBar>
      </div>
    </div>
  );
}
