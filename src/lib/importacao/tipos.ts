import type { Centavos } from "@/lib/moeda";
import type { Evento, Modalidade } from "@/lib/dominio/normalizacao";

export type TipoArquivo = "shift_vendas" | "cielo_vendas" | "cielo_recebiveis";

export const NOME_TIPO: Record<TipoArquivo, string> = {
  shift_vendas: "Vendas do Shift",
  cielo_vendas: "Vendas da Cielo",
  cielo_recebiveis: "Recebíveis da Cielo",
};

export interface ErroLinha {
  /** Linha do arquivo (1 = primeira linha da planilha ou do CSV). */
  linha: number;
  motivo: string;
}

export interface Periodo {
  inicio: string;
  fim: string;
}

export interface RegistroShift {
  linha: number;
  chave: string;
  data_venda: string;
  os: string;
  descricao: string;
  unidade: string;
  pagamento: string;
  modalidade: Modalidade;
  bandeira: string;
  parcelas: number;
  valor: Centavos;
  /** "Numero DOC TED" como veio (texto). null = arquivo sem a coluna (leiaute antigo). */
  doc_ted: string | null;
  /** A linha tem identidade única no arquivo (ou repetições com o mesmo DOC): pode complementar um registro antigo. */
  doc_confirmavel: boolean;
}

export interface RegistroCieloVenda {
  linha: number;
  chave_transacao: string;
  estabelecimento: string;
  cnpj: string;
  data_venda: string;
  hora_venda: string;
  forma_pagamento: string;
  modalidade: Modalidade;
  bandeira: string;
  parcelas: number;
  valor: Centavos;
  status_venda: string;
  motivo: string;
  canal: string;
  captura: string;
  maquina: string;
  nsu: string;
  autorizacao: string;
  cartao: string;
  pedido: string;
  tid: string;
  id_pix: string;
  txid: string;
  evento: Evento;
}

export type Situacao = "liquidado" | "previsto";

export interface RegistroRecebivel {
  linha: number;
  chave: string;
  /** null em lançamentos sem venda (ex.: "Valor cedido em negociação"). */
  chave_transacao: string | null;
  estabelecimento: string;
  data_pagamento: string | null;
  data_lancamento: string | null;
  data_prevista: string | null;
  tipo_lancamento: string;
  forma_pagamento: string;
  modalidade: Modalidade;
  bandeira: string;
  bruto: Centavos;
  taxa: Centavos;
  liquido: Centavos;
  status_pagamento: string;
  situacao: Situacao;
  data_venda: string | null;
  hora_venda: string;
  autorizacao: string;
  nsu: string;
  codigo_venda: string;
  tid: string;
  id_pix: string;
  txid: string;
  id_pagamento_pix: string;
  cartao: string;
  numero_parcela: number | null;
  total_parcelas: number | null;
  valor_total_transacao: Centavos | null;
  maquina: string;
  lote_cielo: string;
  chave_ur: string;
  banco: string;
  agencia: string;
  conta: string;
  eh_ajuste: boolean;
  evento: Evento;
}

export type RegistroPorTipo = {
  shift_vendas: RegistroShift;
  cielo_vendas: RegistroCieloVenda;
  cielo_recebiveis: RegistroRecebivel;
};

export interface Leitura<T extends TipoArquivo = TipoArquivo> {
  tipo: T;
  registros: RegistroPorTipo[T][];
  erros: ErroLinha[];
  /** Período pelo conteúdo: data da venda (Shift e vendas Cielo) ou de pagamento/previsão (recebíveis). */
  periodo: Periodo | null;
  /** Descrição do campo usado no período. */
  campoPeriodo: string;
  /** Período das vendas de origem, quando diferente do principal (recebíveis). */
  periodoVendas: Periodo | null;
  /** Avisos que não impedem a importação (totalizador, linhas fora da conciliação etc.). */
  avisos: string[];
}

export type LeituraQualquer = { [K in TipoArquivo]: Leitura<K> }[TipoArquivo];
