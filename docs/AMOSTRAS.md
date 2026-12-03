# Validação das amostras (02/12/2026)

As três amostras ficam fora do repositório. Os testes `*.amostras.test.ts` e `src/banco/ensaio.test.ts`
as leem da pasta `CONCILIADOR_AMOSTRAS` (ou de Downloads) e são pulados quando elas não existem.

| Amostra | Arquivo | Leiaute | Período pelo conteúdo |
|---|---|---|---|
| Shift | `EXPORTACAODADOS_FYv1py1SH0 (1).csv` | CSV `;`, Windows-1252, 5 colunas | vendas de 19/11/2026 |
| Shift (leiaute novo) | `158710.csv` | CSV `;`, Windows-1252, linha vazia antes do cabeçalho, 6 colunas (com "Numero DOC TED") | vendas de 19/11/2026 (as mesmas 167 linhas) |
| Vendas Cielo | `Vendas_cielo_hoje_detalhe-20261201-1-1-xlsx.xlsx` | "Detalhado de vendas Cielo", 1 aba, cabeçalho na linha 10, 28 colunas | vendas de 01/12/2026 (até 15:18) |
| Vendas Cielo (histórico) | `Vendas_cielo_historico_detalhe-20261119-20261119-1-1-xlsx.xlsx` | "Detalhado de vendas Cielo" exportado pela consulta histórica, 47 colunas, filtro com todos os status | vendas de 19/11/2026 (dia inteiro, com Pix) |
| Recebíveis Cielo | `Recebiveis_cielo_detalhe-20261119-20261119-1-1-xlsx.xlsx` | "Recebíveis Detalhado - Lançamentos", 1 aba, cabeçalho na linha 10, 61 colunas | pagamentos de 19/11/2026; vendas de origem de 19/02 a 19/11/2026 |

## O que cada arquivo traz

**Shift** (167 linhas, R$ 22.946,06): `Data; Descrição; Uni. de coleta; Pagamento; Valor`.
- Descrição sempre "Recebimento da O.S.: NNN-NNNNN-NNN". Duas O.S. têm dois pagamentos (linhas distintas).
- Unidade como texto com CNES ("UNIDADE ELDORADO II - CNES 0394947"). O CNES **não é único**: Matriz e VIP têm 2126281; Call Center e Barreiro têm 0545600.
- Pagamento combina bandeira, modalidade e parcelas: "VISA - DEBITO", "Master-3x Crédito", "VISA - 1X CREDITO", "PIX", "DINHEIRO". Pix 48, débito 43, crédito 52, dinheiro 24.
- Valor em texto pt-BR sem milhar ("25,5", "601").
- **Não tem NSU, código de autorização, ID Pix, hora nem estabelecimento Cielo.**

**Vendas Cielo** (92 linhas, R$ 18.271,59, igual ao totalizador do relatório):
- Estabelecimento (EC, texto com 10 dígitos) e CNPJ da filial: 5 ECs, um CNPJ por EC.
- Forma: Débito à vista, Crédito à vista, Crédito parcelado loja (2 a 6 parcelas). Bandeira. Valor bruto (número).
- Status: 87 "Aprovada", 5 "Não aprovada" (motivo "Não autorizada", sem autorização).
- NSU/DOC (6 dígitos, único no arquivo), código de autorização, número da máquina (8 dígitos com zeros à esquerda), cartão mascarado.
- Filtro "Visualizar vendas Pix: **Não**": o arquivo não tem Pix. TID, ID Pix e TxID vazios.

**Recebíveis Cielo** (126 lançamentos; bruto R$ 7.102,11, taxa −R$ 216,03, líquido R$ 6.886,08, iguais ao totalizador):
- Tipos: Venda parcelada (68), Venda débito (41, incluindo 8 "Débito pré-pago"), Venda Pix (2), **Valor cedido em negociação (15, negativos, sem NSU nem venda)**.
- Status de pagamento: todos "Pago"; data prevista = data de pagamento = 19/11/2026.
- Por lançamento: data da venda, NSU/DOC, autorização, código da venda, nº da parcela e total, valor total da transação, bruto/taxa/líquido, máquina, chave UR, banco/agência/conta.
- Bruto + taxa = líquido em todas as linhas.
- 2 NSU com 5 dígitos: a exportação perdeu o zero à esquerda. O texto é gravado como veio; a chave compara o NSU sem zeros à esquerda.
- Pix: ID Pix (end-to-end, "E" + ISPB do pagador), TxID "CIELO…" e ID de pagamento Pix.

## Shift com "Numero DOC TED" (03/12/2026)

`158710.csv`: `Data;Descricao;Unidade de coleta;Pagamento;Valor;Numero DOC TED`, 167 linhas, R$ 22.946,06. São as mesmas
167 linhas do arquivo antigo (mesma chave de identidade, que não inclui o DOC). O leitor aceita os dois cabeçalhos.

O DOC é gravado como texto, como veio (zeros à esquerda e letras preservados). Para cruzar, vazio, "-" e só zeros
contam como **sem identificador**. Repetições da mesma O.S./pagamento/valor com DOC diferente não têm identidade
confirmável: não recebem o DOC na reimportação (aviso na prévia).

**Cartão (95 linhas com código).** Cruzado com o Detalhado histórico de 19/11, o DOC é o **código de autorização**
da Cielo: com data e modalidade iguais, 69 vendas Cielo têm candidato único e a soma das linhas fecha com o bruto;
**7 delas quitam 2 ou 3 linhas do Shift** (uma O.S. paga em duas linhas com o mesmo cartão, ou O.S. diferentes num
só pagamento), 1 tem bandeira diferente e 2 têm soma diferente. Uma coincidência isolada com NSU não virou regra.

Regra (`conciliarPorDoc` em `src/lib/conciliacao/motor.ts`), só para cartão (revista em 03/12/2026):
- linhas com o mesmo DOC e a mesma data formam o conjunto do código;
- candidato: venda Cielo aprovada (cartão) com a mesma data e o mesmo código de autorização;
- vincula só com **um único candidato** e **um único grupo** de linhas cuja soma é igual ao bruto em centavos
  (todas as linhas do código, ou as de uma só unidade; as demais linhas do código ficam pendentes), sem vínculo
  já gravado nas linhas, na venda ou em outra linha com o mesmo código;
- **o de-para EC → unidade não é exigido.** Se existir de-para confirmado que não inclui a unidade da linha, ou se
  modalidade, bandeira ou parcelas diferirem, o vínculo sai **divergente** (a conferir);
- senão fica **pendente** com o motivo (vários candidatos, mais de um grupo válido, diferença de valor, conflito).
  Linha cujo código não tem candidato segue a regra por atributos (que continua exigindo de-para confirmado).

**Cobertura no ensaio, sem nenhum de-para (como em produção hoje):** 80 das 95 linhas vinculam pelo código a 71
vendas Cielo (8 vendas quitam 2 ou 3 linhas): 78 conciliadas e 2 divergentes. Um grupo de 2 linhas fica pendente
por diferença de valor. O caso real conferido (19/11, DOC = autorização, bruto R$ 50,20, EC sem de-para) sai de
"Pendentes" e vincula como conciliada; o teste o confere quando `CONCILIADOR_CASO_REAL` está definida, sem versionar
os identificadores.

**Vínculo manual de várias linhas (03/12/2026).** Uma venda Cielo pode quitar O.S. cuja soma não fecha em centavos
(caso real de 19/11: duas O.S. de um mesmo DOC somando R$ 0,50 a mais que a venda). O diálogo de vínculo manual
permite selecionar várias linhas do Shift, ou incluir uma linha num vínculo existente (a venda já vinculada aparece
como candidata na pendência), e mostra as O.S., a soma no Shift, o bruto da Cielo e a diferença antes de gravar.
A função `conc_vincular_manual_grupo` grava tudo ou nada: soma = bruto → conciliada; diferente → divergente, com a
diferença registrada e justificativa obrigatória; linha já vinculada a outra transação é recusada. A divergência fica
fora da Baixa no ERP até ser confirmada; confirmada, as O.S. aparecem com a liquidação só na 1ª linha do grupo.
O vínculo automático continua exigindo igualdade exata. O caso real é conferido no ensaio com
`CONCILIADOR_CASO_MANUAL`, sem versionar os identificadores.

**Exportar correções para o Shift (03/12/2026).** XLSX somente de leitura (`src/lib/conciliacao/correcoesShift.ts`):
uma linha por lançamento do Shift com vínculo gravado no período (data da venda), em Divergências ou já confirmado como
conciliado, cuja modalidade, bandeira ou parcelas diferem da transação Cielo. A diferença é recalculada dos valores
originais com a mesma regra do vínculo (`compararForma`); a confirmação preserva o motivo gravado, usado só quando a
transação não pode ser lida. Campo ausente não vira sugestão; diferença só de valor ou de unidade/de-para não entra;
sugestões não gravadas não entram. Identificadores vão como texto (zeros à esquerda); valor individual da linha.
Com as amostras de 19/11 saem exatamente 2 lançamentos: Visa débito → crédito à vista e Visa crédito 3x → Mastercard
crédito 3x, antes e depois de confirmar; o grupo de 2 O.S. com R$ 0,50 a menor na Cielo fica fora.

**Pix (23 linhas com identificador).** Os valores variam (zeros, "-", 8 dígitos, 32 caracteres) e nenhum é igual a
ID Pix, TxID, NSU ou autorização dos Pix da Cielo. O identificador é importado e preservado, mas **não** é usado no
vínculo automático; o Pix segue a regra por atributos.

**Vínculo agrupado.** Uma venda Cielo pode ter várias linhas do Shift (`conc_vinculos.grupo_id`). O banco grava o
grupo inteiro ou nada e confere a soma; confirmar e desfazer agem no grupo. Em Recebimentos a transação continua com
um recebimento por parcela e lista todas as O.S.; na Baixa no ERP há uma linha por O.S. e os valores de liquidação
aparecem só na 1ª linha do grupo, para não somar duas vezes.

## Identidade dos registros (reimportação sem duplicar)

| Registro | Chave |
|---|---|
| Venda Shift | data + O.S. + unidade + pagamento + valor + ordem da ocorrência no arquivo |
| Transação Cielo (cartão) | EC + data da venda + NSU (sem zeros à esquerda) + autorização |
| Transação Cielo (Pix) | EC + ID Pix |
| Lançamento de recebível | chave da transação + nº da parcela + tipo de lançamento |
| Ajuste sem venda (cessão) | EC + tipo + datas + bandeira + valor + chave UR + ordem da ocorrência |

A transação é a mesma tanto no relatório de vendas quanto nos recebíveis: os dois têm EC, data da venda, NSU/DOC e autorização com o mesmo nome. **Isso não pôde ser conferido com dados reais**, porque as vendas (01/12) e os recebíveis (vendas até 19/11) não se sobrepõem.

## Sobreposição real

| Cruzamento | Sobreposição | Resultado |
|---|---|---|
| Shift 19/11 × Vendas Cielo 01/12 | nenhuma | conciliação de vendas não testável com dados reais |
| Vendas Cielo 01/12 × Recebíveis pagos 19/11 | nenhuma | vínculo venda → recebível não testável com dados reais |
| Shift 19/11 × Recebíveis pagos 19/11 | só os 2 Pix vendidos e pagos em 19/11 (EC 3004441413) | R$ 167,00 e R$ 40,00 batem com 2 vendas Pix (2 O.S. distintas) da **Unidade Eldorado II**, únicos valores iguais do dia nessa modalidade |

Os débitos pagos em 19/11 são de vendas de 18/11, e as parcelas são de vendas de fevereiro a outubro: nenhum tem par no Shift de 19/11.

## Vínculo estabelecimento × unidade

Os arquivos não têm campo comum entre unidade do Shift e EC da Cielo, e o banco não tem esse cadastro (`public.unidades` não guarda CNPJ nem EC). Por isso:
- o vínculo é cadastrado na tela Estabelecimentos (EC, opcionalmente por máquina) e só é usado pela regra por atributos depois de **confirmado**; a regra do código de autorização não depende dele;
- o caso real dos 2 Pix indica EC 3004441413 → Eldorado II (CNPJ de destino …0003-18), mas isso é **hipótese**, usada apenas no ensaio.

## Ocorrências da Cielo ("Status da venda")

A exportação histórica de 19/11 lista no filtro os status possíveis: Aprovada, Cancelada parcial, Cancelada total,
Contestada parcial, Contestada total, Desfeita, Em processamento, Não aprovada. O arquivo traz **88 transações**
(R$ 12.958,27, igual ao totalizador): 86 Aprovada e **2 Não aprovada** (crédito parcelado 3x, taxa e líquido zerados,
sem autorização, previsão de pagamento "01/01/1001"). Inclui os 2 Pix de 19/11, que são as mesmas transações dos recebíveis.

Regra da visão (`src/lib/conciliacao/ocorrencias.ts`):
- lista por padrão o que não é "Aprovada", só das transações vindas do relatório de vendas;
- grupos: em processamento (ainda sem resultado) | não concluída (não aprovada, desfeita) | cancelamento | contestação |
  **A verificar** (status vazio ou fora da lista, mostrando o texto original);
- não contam como venda aprovada: não aprovada, desfeita, cancelada total, em processamento e a verificar. Cancelamento
  e contestação parciais e contestação total contam (a venda foi aprovada) e seguem fora do vínculo automático;
- parciais: status e valor bruto como vieram; o arquivo não informa o valor do ajuste e o app não o deduz. O banco guarda
  do relatório de vendas só o valor bruto (taxa e líquido do relatório de vendas não são gravados);
- a visão só lê: não grava vínculo nem recebimento. Reimportar atualiza o status sem mexer em vínculos.

Só "Aprovada" e "Não aprovada" foram observados em dados reais; os demais status foram testados com dados sintéticos.

## Cancelamentos e chargebacks

Nenhuma das amostras traz cancelamento ou chargeback. O app sinaliza quando o status da venda ou o tipo de lançamento contém "cancel", "estorno", "chargeback" ou "contestação". A regra não foi conferida com dados reais.

## Previsto × liquidado

Só "Pago" foi observado. Regra: status "Pago" com data de pagamento = **liquidado**; qualquer outro status = **previsto** (não comprova a liquidação). Um lançamento liquidado não volta a previsto se um arquivo antigo for reimportado.

## Recorte real que falta para homologar

A homologação com dados reais é um resultado separado da publicação: o app pode estar no ar sem ela.

1. **Shift e Vendas Cielo da mesma data de venda D**, do dia inteiro, com o filtro "Visualizar vendas Pix: **Sim**"
   (o relatório de vendas de 01/12 parou às 15:18 e veio sem Pix).
2. **Recebíveis que cubram a liquidação dessas vendas.** Recorte inicial: data de pagamento de D a D+31, que cobre
   débito (D+1), Pix e crédito à vista (D+30) e a 1ª parcela do parcelado. Se possível, incluir a agenda futura
   (status diferente de "Pago").
3. **Parcelas com liquidação posterior a D+31:** do 2º pagamento em diante, as parcelas caem depois do recorte e a
   venda fica "parcial" até que os recebíveis seguintes sejam importados. A tela Recebimentos mostra quantas parcelas
   foram liquidadas e a próxima previsão; essas vendas são a lista para acompanhar nos meses seguintes.
4. **De-para confirmado pelo Financeiro** entre cada estabelecimento Cielo (EC, e máquina se um EC atender a mais de
   uma unidade) e a unidade do Shift.

**Pendente de confirmação:** EC 3004441413 → Unidade Eldorado II. É só hipótese (usada nos testes); em produção
o vínculo não foi cadastrado e nada concilia por ele até o Financeiro confirmar.
