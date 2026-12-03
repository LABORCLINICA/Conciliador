/** Linhas das views do banco → tipos do motor. Valores numeric(18,2) viram centavos aqui. */
import { paraCentavos } from "@/lib/moeda";
import type { Modalidade } from "@/lib/dominio/normalizacao";
import type { TransacaoCielo, VendaShift, VinculoEstabelecimento } from "./motor";

export interface LinhaShift {
  id: string;
  data_venda: string;
  unidade: string;
  modalidade: string;
  bandeira: string;
  parcelas: number;
  valor: number | string;
  doc_ted?: string | null;
}

export interface LinhaTransacao {
  id: string;
  estabelecimento: string;
  maquina: string | null;
  data_venda: string;
  modalidade: string;
  bandeira: string;
  parcelas: number;
  valor: number | string;
  status_venda: string | null;
  evento: string | null;
  autorizacao?: string | null;
}

export interface LinhaEstabelecimento {
  estabelecimento: string;
  maquina: string;
  unidade_shift: string;
  confirmado: boolean;
}

export function vendaShiftDaLinha(l: LinhaShift): VendaShift {
  return {
    id: l.id, data_venda: l.data_venda, unidade: l.unidade, modalidade: l.modalidade as Modalidade,
    bandeira: l.bandeira, parcelas: l.parcelas, valor: paraCentavos(l.valor), doc_ted: l.doc_ted ?? null,
  };
}

export function transacaoDaLinha(l: LinhaTransacao): TransacaoCielo {
  return {
    id: l.id, estabelecimento: l.estabelecimento, maquina: l.maquina, data_venda: l.data_venda,
    modalidade: l.modalidade as Modalidade, bandeira: l.bandeira, parcelas: l.parcelas, valor: paraCentavos(l.valor),
    status_venda: l.status_venda, evento: l.evento, autorizacao: l.autorizacao ?? null,
  };
}

export function vinculoDaLinha(l: LinhaEstabelecimento): VinculoEstabelecimento {
  return { estabelecimento: l.estabelecimento, maquina: l.maquina, unidade: l.unidade_shift, confirmado: l.confirmado };
}
