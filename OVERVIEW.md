# Agent Recall

Chama de volta a sessão dona de uma release do `dboltbr/dbolt` que fica vermelha (com o
desfecho do rollback do vigia e o congelamento da `main`), avisa as outras sessões da faixa sem
pedir ação, e chama a sessão da faixa (ou a do culpado apontado) quando a release é barrada antes
da produção. O mesmo repositório traz os plugins do OpenCode e do Claude Code (`claude/`,
marketplace `agent-recall`). Lê as notas `refs/notes/release-watch` e `refs/notes/release-blocked` a cada 30 s e grava o heartbeat
`~/.local/state/agent-recall/paseo.alive`. Configuração em `~/.config/agent-recall/config.json`.

Mostra o status das releases no Paseo em três lugares: o ícone na sidebar esquerda (com o
overview de produção, fila e último release), a pílula no composer do agente que fez o push e a
tela Releases (com a conversa do vigia inline). Notifica o usuário quando uma release fica
vermelha, é revertida ou falha, e quando o Mergify ejetou um PR da fila — o toque abre a sessão
dona ou a tela Releases. O agente pode ler o mesmo status pela tool `release_status`, anexada às
sessões ligadas a uma release ou PR em andamento.

Limites conhecidos (chamado perdido quando o poller morre no meio, porta da trava tomada, troca
de versão): README, seção "Limites conhecidos".
