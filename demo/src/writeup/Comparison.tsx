// The comparison table, from comparison.ts. On a phone each row is a card, so nothing scrolls
// sideways at 375 px.
import { CHECKED, COMPARISON } from './comparison.ts';

export function Comparison() {
  return (
    <table className="wu-compare">
      <caption>Durable agents, as of {CHECKED}</caption>
      <thead>
        <tr>
          <th scope="col">Project</th>
          <th scope="col">What it is</th>
          <th scope="col">How Steadfast differs</th>
        </tr>
      </thead>
      <tbody>
        {COMPARISON.map((row) => (
          <tr key={row.project}>
            <th scope="row">
              <a href={row.link}>{row.project}</a>
              <span className="wu-checked">Checked {row.checked}</span>
            </th>
            <td data-label="What it is">{row.what}</td>
            <td data-label="How Steadfast differs">{row.differs}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
