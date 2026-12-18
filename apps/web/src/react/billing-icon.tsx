const icons = {
  payment:
    'M5 4.5h14q2.5 0 2.5 2.5v10q0 2.5-2.5 2.5H5q-2.5 0-2.5-2.5V7q0-2.5 2.5-2.5ZM3 9.5h18M6.5 15h4',
  subscription: 'M3.5 10a8.7 8.7 0 0 1 15-4l2 2m0-5v5h-5m5 6a8.7 8.7 0 0 1-15 4l-2-2m0 5v-5h5',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-12 13a8.4 8.4 0 0 1 16 0',
  external: 'M5 19 19 5M6 5h13v13',
  refresh: 'M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 14-3l3 4m-18 4 3 4a8.5 8.5 0 0 0 14-3',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
};

export function BillingIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
