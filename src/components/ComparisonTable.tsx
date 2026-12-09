import { useState } from 'react';
import type { ComparisonTableVM } from '@/lib/types';

export function ComparisonTable({ table }: { table: ComparisonTableVM }) {
  const [dimension, setDimension] = useState(table.rows[0]?.key);
  const row = table.rows.find(item => item.key === dimension) ?? table.rows[0];
  return <section className="comparison" data-testid="comparison-table">
    <h3>机型对比</h3>
    <table className="table-fixed w-full" aria-label="机型配置与取舍对比">
      <colgroup><col className="label-column" />{table.columns.map(c => <col key={c.sku_id} />)}</colgroup>
      <thead><tr><th scope="col">对比维度</th>{table.columns.map(c => <th scope="col" key={c.sku_id}><span className="line-clamp-2" title={c.display_name}>{c.display_name}</span></th>)}</tr></thead>
      <tbody>{table.rows.map(item => <tr key={item.key}><th scope="row">{item.label}</th>{item.values.map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody>
    </table>
    {row && <div className="compact-comparison">
      <label>比较项目<select value={row.key} onChange={event => setDimension(table.rows[event.target.selectedIndex]?.key)}>
        {table.rows.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <dl>{table.columns.map((column, i) => <div key={column.sku_id}><dt>{column.display_name}</dt><dd>{row.values[i]}</dd></div>)}</dl>
    </div>}
    <p>{table.footer_note}</p>
  </section>;
}
