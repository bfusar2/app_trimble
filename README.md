# Corte DXF — extensão do Trimble Connect (Web)

Gera um **DXF** a partir do plano de corte (**tesoura**) do Visualizador 3D do
Trimble Connect for Browser. Cada tipo de elemento vira uma camada
(`IFCWALL`, `IFCSLAB`, `IFCCOLUMN`, …) com cor própria.

> Também neste repositório: **[Coordenadas CSV](coordenadas/README.md)**, extensão separada que
> numera pontos marcados no modelo, cria pontos médios e exporta/importa coordenadas em CSV.
> Manifesto: `https://bfusar2.github.io/app_trimble/coordenadas/manifest.json`.

## Como funciona

Para modelos que excedem a capacidade do navegador, a versão 9 também exporta
a configuração da tesoura para o **[Corte DXF Local](companion/README.md)**.
O auxiliar Windows prepara os IFCs do computador, mantém a geometria em disco
e reutiliza esse resultado nos cortes seguintes. O fluxo original no navegador
continua disponível. Veja os testes comparativos em `experiments/thatopen/` e
`native-bench/`.

1. Lê o plano de corte ativo no visualizador (`viewer.getSectionPlanes`).
2. Tenta reutilizar o **IFC original** fornecido pelo visualizador. Quando não está disponível, baixa o original pela API do Trimble Connect com o token do usuário.
3. Abre cada IFC em um worker separado no navegador ([web-ifc](https://github.com/ThatOpen/engine_web-ifc)) e encerra esse worker após o arquivo, liberando sua memória.
4. Alinha as coordenadas do IFC com as do visualizador comparando caixas envolventes dos mesmos objetos.
5. Calcula a interseção do plano com todos os triângulos e junta os segmentos em polilinhas.
6. Projeta também os contornos dos elementos entre o plano e a profundidade informada.
7. Baixa o `.dxf` (R12, unidades em mm ou m).

Nada sai do navegador do usuário: não existe servidor próprio.

O cache da sessão guarda até 64 MB de IFCs por projeto, modelo e revisão. Arquivos
maiores são processados sem permanecer no cache. **Limpar cache de IFCs** libera
esses bytes. **Cancelar geração** interrompe o download ou o leitor em execução.
Com **Só objetos selecionados**, os modelos sem seleção são dispensados antes
da leitura. IFCs acima de 1 GiB são ignorados, preferencialmente pela consulta de
metadados antes do download. Falhas de um arquivo também permitem continuar com
os demais: o download é identificado como `corte_parcial_...dxf` e o painel lista
os IFCs omitidos. Se nenhum arquivo funcionar, não há DXF para baixar. O botão
**Baixar Log** salva os detalhes completos, incluindo a etapa e, quando disponível,
o elemento IFC que interrompeu a leitura.

### Pontos marcados

Com **Incluir pontos marcados** (ligado por padrão), os pontos de **Medir → Ponto** e do
[Coordenadas CSV](coordenadas/README.md) entram no DXF:

- camada `PONTOS`: um `POINT` (encaixe *nó* do CAD), círculo com X e o nome, com a descrição
  quando houver (ex.: `Pilar C8 - topo`). Os nomes são os do Coordenadas CSV quando ele foi
  aberto na mesma aba; os demais pontos recebem P1, P2… na ordem de criação;
- camada `PONTOS_COORD`: as coordenadas do Trimble em metros (`X 734810,410  Y 7527201,640  Z 445,950`).

Os pontos usam a mesma projeção 2D comum do visualizador usada pelos IFCs alinhados e são
projetados no plano do corte: todos entram, mesmo fora da faixa de profundidade. O **Log** mostra
a distância de cada ponto ao plano. Os pontos ainda não entram no **Corte DXF Local**.

### Hachura do CAD (HATCH)

Com **Hachurar peças cortadas** e **Hachura do CAD (ANSI31, gera DXF 2000)** (ambas ligadas por padrão),
cada peça cortada vira **um objeto `HATCH`** na camada `HACHURA`, com o padrão `ANSI31` do AutoCAD
(linhas a 45°, 100 mm de distância; 0,1 m com DXF em metros). No AutoCAD dá para trocar padrão, escala
e cor como em qualquer hachura. Furos e ilhas da mesma peça são mantidos (estilo normal, par/ímpar).
A hachura fica atrás das linhas de vista e de corte e não é associativa (não acompanha o contorno
se você editar a polilinha).

Para ter `HATCH`, o arquivo inteiro sai em **DXF 2000 (AC1015)**, e não em R12. O formato 2000 usa
`LWPOLYLINE` e, na medição com 300 paredes cortadas, o arquivo ficou cerca de 5x menor (196 KB contra
1032 KB) e mais rápido de gerar, porque cada peça deixa de gerar dezenas de linhas. Sem a hachura, o
mesmo desenho em 2000 também fica menor (74 KB contra 92 KB). Desmarque a opção para voltar às linhas
soltas em DXF R12, que programas mais antigos leem. Textos com acento saem como `\U+XXXX`, que o CAD
lê como Unicode. A estrutura fixa do arquivo (cabeçalho, tabelas, OBJECTS) vem de
`dxf2000-template.js`, gerado por `tools/gerar-modelo-dxf2000.py`. O **Corte DXF Local** ainda não usa
`HATCH`.

### Por que DXF e não DWG?
DWG é um formato fechado da Autodesk e não existe gerador gratuito que rode no navegador.
O DXF abre direto no AutoCAD, BricsCAD, ZWCAD, QCAD etc. Para ter DWG:
- **AutoCAD:** abrir o `.dxf` → *Salvar como* → `.dwg`; ou
- **ODA File Converter** (gratuito): converte uma pasta inteira de DXF para DWG.

### Limitações
- Só modelos **IFC** (RVT, SKP, DWG 3D etc. precisam ser exportados como IFC antes).
- Corta com **um plano** por vez (a tesoura de plano; caixa de corte ainda não).
- Linhas ocultas só consideram os elementos do mesmo IFC (cada arquivo é lido isoladamente para poupar memória): um IFC não esconde linhas de outro. Com **Só objetos selecionados**, só os selecionados escondem linhas. O **Corte DXF Local** ainda não separa linhas ocultas.

### Profundidade do corte

Digite a **Profundidade da vista (m)** no painel, por exemplo `5` para incluir os
elementos até 5 metros a partir da tesoura. O valor é sempre em metros, mesmo quando
o DXF é exportado em milímetros. O padrão é 5 m. Use **Inverter sentido da profundidade**
para obter a vista do outro lado do plano; por padrão a faixa segue o sentido oposto
à normal do plano (em uma planta com normal para cima, olha para baixo).

Elementos que não tocam a tesoura também aparecem se estiverem dentro da faixa.
Objetos que atravessam o limite são recortados à profundidade informada; esse limite
também pode produzir um contorno de recorte. Com profundidade `0`, o app mantém a
exportação anterior, somente das interseções com o plano.

As linhas do plano continuam nas camadas por tipo IFC (`IFCWALL`, `IFCSLAB`, etc.).
Os contornos da vista ficam em camadas separadas com sufixo `_VISTA`, em cinza,
para facilitar ligar/desligar a projeção no CAD. As contagens de corte e vista podem
incluir o mesmo elemento; o total conta cada elemento uma vez por modelo.

### Linhas ocultas (desenho técnico)

Com **Linhas ocultas tracejadas** (ligado por padrão), a vista deixa de tratar todas as
linhas como iguais. A câmera fica sobre a tesoura e olha para dentro da faixa de
profundidade; cada trecho de linha é comparado com o que está mais perto dela:

- **`<TIPO>_VISTA`** (cinza, contínua): trechos visíveis;
- **`<TIPO>_OCULTA`** (cinza, tipo de linha `HIDDEN`, tracejada): trechos atrás de outra face
  ou **dentro do material cortado** (a peça cortada tem "tampa" no plano, então o que está
  embutido nela, como um pilar dentro de parede, é oculto; vazios do contorno ficam visíveis);
- camadas de corte (`IFCWALL`, …): sem mudança, sempre contínuas.

A linha oculta que coincide com uma visível (a base de uma caixa sob o seu topo, por exemplo)
não é repetida, e a parte do elemento que está antes da tesoura não esconde nada, pois foi
cortada. As tolerâncias são de 1 mm (coincidência) e 2 mm (profundidade). O tracejado tem
traço de 200 mm e vão de 100 mm no desenho (2 mm e 1 mm no papel em 1:100); ajuste `LTSCALE`
no CAD se precisar. Desmarcando a opção, todas as linhas ficam em `_VISTA`, como antes.

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `index.html`, `style.css`, `icon.svg` | Tela da extensão |
| `app.js` | Integração com o Trimble Connect (plano, modelos, token, download) |
| `align.js` | Alinhamento IFC × visualizador (escala, rotação em Z e deslocamento X/Y/Z) |
| `guid.js` | Conversão e normalização de GUIDs IFC ↔ UUID |
| `ifc.js`, `ifc-client.js`, `ifc-worker.js` | Leitura do IFC em Web Worker descartável e corte da geometria |
| `model-source.js` | Reaproveitamento do IFC do host, validação de tamanho e cache LRU de 64 MB |
| `section.js` | Matemática do corte e montagem das polilinhas |
| `depth.js` | Projeção de arestas e contornos na faixa de profundidade |
| `hidden.js` | Separa linhas visíveis e ocultas (camadas `_VISTA` e `_OCULTA`) |
| `drawing.js` | Hachuras a 45° e eixos IFC (`IfcGrid`) |
| `dxf.js` | Gerador do arquivo DXF (R12; escolhe DXF 2000 quando há hachura nativa) |
| `dxf2000.js`, `dxf2000-template.js` | Escritor DXF 2000 com `HATCH` e a estrutura fixa do arquivo |
| `trimble-job.js` | Exportação da configuração do corte para o Corte DXF Local |
| `manifest.json` | Registro da extensão no Trimble Connect |
| `test/` | IFC de teste e páginas que rodam os testes sem o Trimble |

## Publicar (GitHub Pages)

Já publicado em <https://bfusar2.github.io/app_trimble/> (repositório `bfusar2/app_trimble`,
GitHub Pages servindo a branch `main`). Para atualizar, basta fazer commit e push na `main`;
o site se atualiza em cerca de 1 minuto.

**URL do manifesto:** `https://bfusar2.github.io/app_trimble/manifest.json`

**A cada publicação, aumente o número em `index.html` (`app.js?v=N`).** O GitHub Pages
manda o navegador guardar os arquivos por 10 minutos; o número novo força o download
da versão nova. A versão aparece ao lado do título do painel.

## Testes

Com o servidor local rodando, abra no navegador:
- `test/unitarios.html` — conversão de GUID e medidas em cortes horizontais, verticais e inclinados;
- `test/alinhamento.html` — alinhamento IFC × visualizador (UTM, milímetros, girado, objetos errados);
- `test/teste.html` — corte completo do IFC de exemplo.
- `test/profundidade.html` — geometria da vista, limites de profundidade, sentido e projeção;
- `test/profundidade-ifc.html` — corte e vista com IFC real, seleção e DXF, com comparação visual.
- `node test/dxf2000.mjs` e `python3 test/validar_dxf2000.py` — DXF 2000 com HATCH (estrutura, handles, tabelas; o Python valida com o ezdxf);
- `node test/hidden.mjs` — linhas ocultas: cobertura por faces, tampa do corte, vazios, mm e m, camada tracejada no DXF e `cutModel` com modelo simulado;
- `node test/hidden-extra.mjs` — linhas ocultas em plano vertical e inclinado, sentido +1/-1, espelhamento, coordenadas UTM grandes em mm, cilindros, faces de perfil e quase de perfil;
- `test/lote.html` — vários IFCs, cache, cancelamento e falhas, com o Trimble simulado;
- `test/pontos-dxf.html` — pontos marcados no DXF (com e sem alinhamento, em mm e m, nomes do Coordenadas CSV);
- `test/coordenadas.html` — CSV, nomes e desenho dos pontos do Coordenadas CSV.

## Alinhamento

O app compara caixas envolventes dos mesmos objetos no IFC e no Visualizador 3D para detectar
unidade (potência de 10), rotação em torno de Z e deslocamento (X, Y, Z) — incluindo ajustes
feitos em **Posição de modelo** no Trimble Connect. Todos os IFCs alinhados, os eixos e os pontos
marcados são projetados no **mesmo referencial 2D do visualizador**, garantindo que modelos
movidos/girados saiam na posição e no ângulo corretos no DXF.

O app só aceita o alinhamento se o erro mediano ficar abaixo de 10 cm. Se o alinhamento
automático não for possível (objetos não encontrados no visualizador ou menos de 3 referências
com separação horizontal), o corte usa as coordenadas do próprio IFC e avisa no final para
conferir no CAD.

## Registrar no Trimble Connect

1. Abra o projeto em <https://web.connect.trimble.com> (precisa ser **administrador do projeto**).
2. **Configurações → Aplicativos e Recursos → + Adicionar personalizado**.
3. Cole a URL do manifesto e clique em **Adicionar**. Ative o interruptor.
4. Abra um modelo IFC no Visualizador 3D, crie um corte com a **tesoura** e abra o painel **Corte DXF**.
5. Na primeira vez, autorize o acesso quando o Trimble Connect pedir.

## Testar sem o Trimble

Abra `index.html` direto (fora do Trimble Connect): ele entra em **modo local**,
onde você escolhe um IFC do computador e digita o plano (ponto e normal em mm).
Precisa de um servidor local, por exemplo: `python -m http.server 8080` e abrir
<http://localhost:8080>.

## Se algo der errado

- Abra **Log** no rodapé do painel. Ele mostra o alinhamento calculado (escala, rotação em Z, deslocamento em metros e erro).
- Se o download do modelo falhar, use **Carregar IFC do computador** no painel: o arquivo é alinhado com o modelo aberto.
- Se um modelo tiver inclinação nos eixos X ou Y em **Posição de modelo** (fora do plano horizontal) ou escala diferente de potência de 10, o alinhamento automático não cobre essa rotação 3D; confira no Log.
