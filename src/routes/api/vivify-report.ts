import { createFileRoute } from '@tanstack/react-router';

import { listVivifyReports, receiveVivifyReport } from '../../server/vivify-reports.server';

export const Route = createFileRoute('/api/vivify-report')({
  server: {
    handlers: {
      GET: () => listVivifyReports(),
      POST: ({ request }) => receiveVivifyReport(request),
    },
  },
});
