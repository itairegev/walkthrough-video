const STORE = 'ledgerly.invoices';
const saved = () => JSON.parse(localStorage.getItem(STORE) ?? '[]');

// Fixed demo data, so every filming shows the same rows.
function seeded() {
  const customers = [
    'Bluebird Coffee', 'Harbor & Pine', 'Kestrel Design', 'Maple Clinic', 'Orbit Freight',
    'Saffron Kitchen', 'Tidewater Labs', 'Juniper Books', 'Copperfield Events', 'Lumen Fitness',
  ];
  const statuses = ['Paid', 'Paid', 'Sent', 'Paid', 'Overdue'];
  const currencies = ['USD', 'USD', 'EUR', 'USD', 'GBP'];
  return Array.from({ length: 40 }, (_, i) => ({
    number: 1040 - i,
    customer: customers[(i * 3) % customers.length],
    issued: new Date(Date.UTC(2026, 11, 18 - i * 2)).toISOString().slice(0, 10),
    status: statuses[i % statuses.length],
    currency: currencies[i % currencies.length],
    amount: 180 + ((i * 737) % 4200),
  }));
}

const money = ({ amount, currency }) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
const day = (iso) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function showList() {
  const invoices = [...saved().reverse(), ...seeded()];
  document.querySelector('#invoices').replaceChildren(...invoices.map((invoice) => {
    const row = document.createElement('tr');
    const status = cell('');
    const badge = document.createElement('span');
    badge.className = `badge ${invoice.status.toLowerCase()}`;
    badge.textContent = invoice.status;
    status.append(badge);
    row.append(
      cell(`INV-${invoice.number}`),
      cell(invoice.customer),
      cell(day(invoice.issued)),
      status,
      cell(money(invoice), 'num'),
    );
    return row;
  }));
  document.querySelector('#summary').textContent = `${invoices.length} invoices`;
  document.querySelector('#new-invoice').addEventListener('click', () => location.assign('/new.html'));
  document.querySelector('#export').addEventListener('click', () => {
    const rows = invoices.map((i) => [`INV-${i.number}`, i.customer, i.issued, i.status, i.currency, i.amount]);
    const csv = [['Number', 'Customer', 'Issued', 'Status', 'Currency', 'Amount'], ...rows]
      .map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','))
      .join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.download = 'invoices.csv';
    link.click();
    URL.revokeObjectURL(link.href);
    document.querySelector('#export-status').textContent = `Exported ${invoices.length} invoices to invoices.csv`;
  });
}

function showForm(form) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const invoices = saved();
    invoices.push({
      number: 1041 + invoices.length,
      customer: data.get('customer'),
      issued: new Date().toISOString().slice(0, 10),
      status: 'Sent',
      currency: data.get('currency'),
      amount: Number(data.get('amount')),
    });
    localStorage.setItem(STORE, JSON.stringify(invoices));
    location.assign('/');
  });
}

const form = document.querySelector('#invoice-form');
if (form) showForm(form);
else showList();
