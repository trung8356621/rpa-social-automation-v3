'use strict';

// ACP descriptions are provider-controlled. Business authorization is enforced
// by the run's MCP endpoint, never by matching text in a permission request.
function decidePermission(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const option = options.find(item => item.kind === 'reject_once');
  return { decision: 'reject', tool: null, optionId: option?.optionId ?? null };
}
module.exports = { decidePermission };
