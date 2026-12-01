import type { ComparisonTableVM } from '@/lib/types';

export function ComparisonTable({ table }: { table: ComparisonTableVM }) {
  return <section className="comparison" data-testid="comparison-table">
    <h3>机型对比</h3>
    <table className="table-fixed w-full" aria-label="机型配置与取舍对比">
      <colgroup><col className="label-column" />{table.columns.map(c => <col key={c.sku_id} />)}</colgroup>
      <thead><tr><th scope="col">对比维度</th>{table.columns.map(c => <th scope="col" key={c.sku_id}><span className="line-clamp-2" title={c.display_name}>{c.display_name}</span></th>)}</tr></thead>
      <tbody>{table.rows.map(row => <tr key={row.key}><th scope="row">{row.label}</th>{row.values.map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody>
    </table>
    <p>{table.footer_note}</p>
  </section>;
}
