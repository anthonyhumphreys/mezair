import { Button } from '../ui';
import { type CloudExchange, quoteExchange } from './cloud-exchange';

export function CloudDraftActions({
  draft,
  exchange,
  limit,
  busy,
  value,
  change,
}: {
  draft?: string;
  exchange?: CloudExchange;
  limit: number;
  busy: boolean;
  value: string;
  change: (text: string) => void;
}) {
  const context =
    exchange && exchange.question.length + exchange.answer.length <= limit
      ? quoteExchange(exchange)
      : undefined;
  return (
    <>
      {draft?.trim() && !value && (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || draft.length > limit}
          onClick={() => change(draft)}
        >
          Copy chat draft text
        </Button>
      )}
      {exchange && (!context || !value.startsWith(context)) && (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || !context || value.length + context.length > limit}
          title={
            context && value.length + context.length <= limit
              ? 'Copy the previous question and answer into the editable task'
              : 'The previous exchange is too long for this task'
          }
          onClick={() => {
            if (context) change(context + value);
          }}
        >
          Add last exchange
        </Button>
      )}
    </>
  );
}
