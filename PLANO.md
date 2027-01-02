# Plano de implantação do Poliglota Studio

O app funciona como estúdio de tradução **híbrido**: suporta importação para tradução manual **ou** OCR local (Tesseract.js) + tradução automática clássica sem IA (NMT/SMT, ou LibreTranslate opcional no servidor), mantendo revisão humana, banco de palavras e exportação preservando layout. O APK incorpora a interface e guarda a biblioteca no dispositivo. O trabalho e a Action usam a branch `main`.

| Etapa | Mudanças | Critério de aceite |
| --- | --- | --- |
| 1. Proteger o trabalho | Gravação confirmada pelo IndexedDB, rascunho automático por segmento, aprovação separada e cópia de segurança restaurável. | Uma falha de gravação mantém a edição disponível. A restauração recusa IDs duplicados em uma única transação. |
| 2. Corrigir importação e termos | Preservar prévias ao trocar de aba, guardar imagens de referência e recuperar imagens ausentes de projetos antigos. Identificar termos pelo texto e pelo par de idiomas. | Um lote de 16 páginas mantém as imagens e a tradução após recarregar. Termos iguais de idiomas diferentes podem coexistir. |
| 3. Melhorar revisão e entrega | Marcar regiões manualmente, inserir termos do Banco de Palavras, avançar com Ctrl/⌘+Enter e escolher se a exportação inclui rascunhos. Gerar PDF pesquisável para texto no repertório suportado pela fonte do PDF. | Cada região pode receber uma tradução. A exportação padrão inclui somente trechos aprovados. PDF com regiões ou caracteres fora do repertório usa renderização visual. |
| 4. Entregar Android para teste | Executar a Action manual na `main`, validar tipos, auditar dependências, compilar e testar fluxos em Chromium com tamanhos de desktop e celular. Montar o APK debug, verificar a assinatura e disponibilizar o artefato. | Baixar o APK assinado, instalar em Android 7 ou superior e verificar abertura, importação, revisão e compartilhamento de arquivo em um aparelho. |
| 5. Ajustar com os resultados de uso | Validar documentos grandes, PDFs com múltiplas colunas, memória em aparelhos modestos, comportamento do WebView e exportação pesquisável com fontes para mais alfabetos. | Definir limites de arquivos com medições em aparelho e registrar casos de regressão reproduzíveis. |

## Gerar o APK

1. No GitHub, abra **Actions → Testar e gerar APK → Run workflow**, selecione **main** e execute.
2. Quando a execução estiver verde, baixe **poliglota-studio-android** na seção **Artifacts**. Extraia o ZIP e abra `app-debug.apk` no Android.
3. No aparelho, importe um texto ou mangá, salve uma tradução, feche e reabra o app e exporte em TXT. Confira se o Android mostra a folha de compartilhamento e se o arquivo inclui a tradução.

O APK é de teste. Builds debug de máquinas diferentes podem ter assinaturas diferentes. Caso o Android exija reinstalação, baixe a cópia em **Backup → Baixar cópia** antes de remover a versão anterior e restaure o arquivo no app atualizado. Para incluir uma edição aberta no backup, use **Salvar rascunho** ou **Salvar e aprovar** antes de exportar a cópia.

## Validação local

```sh
bun install --frozen-lockfile
bun run lint
bun run build
bunx --no-install playwright install chromium
bun run test:e2e
```

## Fotografar um mangá físico

Abra **Documentos e Mangás → Lote de Mangá → Fotografar página** e faça uma foto de cada página. Confira a ordem do lote e importe. Na revisão, use **Marcar região** para indicar o primeiro balão e **Adicionar região** para os demais. Digite e aprove a tradução de cada trecho. Exporte **.TXT** para ler a tradução em sequência ou **Baixar PDF traduzido** para reunir as páginas com as traduções nas regiões marcadas.

O APK chama a câmera do Android somente no botão de captura. Android pode abrir a câmera diretamente, pois o aplicativo de câmera é quem tem acesso ao sensor. Após a captura, é possível importar para tradução manual (marcando regiões) ou usar OCR local e tradução automática sem IA.
