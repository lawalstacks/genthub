import { Pagination } from "@cloudflare/kumo";

type TablePaginationProps = {
  page: number;
  setPage: (page: number) => void;
  perPage: number;
  totalCount: number;
};

/**
 * Bordered footer for a table that renders Kumo pagination only when there is
 * more than one page of data. Sits flush under a Kumo <Table>.
 */
export function TablePagination({ page, setPage, perPage, totalCount }: TablePaginationProps) {
  if (totalCount <= perPage) return null;
  return (
    <div className="border-t border-kumo-hairline px-4 py-3">
      <Pagination page={page} setPage={setPage} perPage={perPage} totalCount={totalCount} />
    </div>
  );
}
