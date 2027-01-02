# Radar Shopee — LAB 287
Backend separado da narração Kore. O app usa o LAB 286 como base e preserva as campanhas.
## Ativação no celular
1. Chrome, modo computador: https://dash.cloudflare.com/ · entre na mesma conta do Worker de narração.
2. Workers & Pages → Create application → GitHub. Selecione o repositório que contém o diretório radar-server (confirme o repositório do laboratório antes de enviar).
3. Nome: achadinhos-radar. Branch: a que contém o código, normalmente main. Root directory: radar-server. Build command: vazio. Deploy command: npx wrangler deploy. Plano Workers Free.
4. Confirme a URL https://achadinhos-radar.edgartrindade2023.workers.dev. Se ela for diferente, é necessário modificar o endereço do Worker no LAB antes de usar.
5. Settings → Variables and Secrets → Add → tipo Secret. Cadastre SHOPEE_APP_ID (AppID), SHOPEE_SECRET (nova senha API), RADAR_ACCESS_TOKEN (senha aleatória exclusiva de 32+ caracteres). Salve/Deploy. Não envie as credenciais ao chat nem ao GitHub.
6. Se o LAB não estiver no domínio https://edgartrindade2023-netizen.github.io, configure RADAR_ALLOWED_ORIGIN como a origem HTTPS exata do laboratório, sem caminho ou barra final (ex.: https://nome.pages.dev). Não use *.
7. No app LAB 287, aba Radar, digite somente a senha exclusiva do Radar e procure um produto.
8. Se a Shopee recusar a consulta, valide os campos e assinatura na documentação autenticada em https://affiliate.shopee.com.br/open_api. Nunca remova a autenticação do backend.

## Proteção
- Consulta fixa e assinada no servidor; não recebe GraphQL arbitrária. Token do Radar não é persistido no navegador. CORS de uma origem exata mais autenticação obrigatória.
- RADAR_LIMIT: 20 requisições autorizadas por minuto por região Cloudflare. Plano Free tem cotas. Não há operações de escrita ou pedidos.
- Dados exibidos conforme retorno da API. Vendas da API não são vendas de 7 dias. Preços e comissão podem mudar.
- Foto só deve ser usada comercialmente após confirmar a autorização do titular. Se CORS bloquear o download, será necessária importação manual. Registro na Proteção permanece necessário.
- Campanhas, convites e TikTok Shop continuam locais; sem scraping, sem importação de vídeos de terceiros.
- Testes simulados: node --test radar-server/*.test.mjs. Consulta autenticada e validação Android pendentes.
- frontend.js é a fonte de referência da integração incluída em index.html, não é necessário hospedá-la separadamente.
Diagnóstico do Radar atualizado
