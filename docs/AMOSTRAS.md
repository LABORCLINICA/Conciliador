# Validação das amostras (02/12/2026)

As três amostras ficam fora do repositório. Os testes `*.amostras.test.ts` e `src/banco/ensaio.test.ts`
as leem da pasta `CONCILIADOR_AMOSTRAS` (ou de Downloads) e são pulados quando elas não existem.

| Amostra | Arquivo | Leiaute | Período pelo conteúdo |
|---|---|---|---|
| Shift | `EXPORTACAODADOS_FYv1py1SH0 (1).csv` | CSV `;`, Windows-1252, 5 colunas | vendas de 19/11/2026 |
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
- o vínculo é cadastrado na tela Estabelecimentos (EC, opcionalmente por máquina) e só concilia depois de **confirmado**;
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
