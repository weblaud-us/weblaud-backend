/**
 * What a staff member may do in Finance — see FinanceAccessGuard. Separate
 * from Role on purpose: being an admin does not open the company's books, and
 * someone who only reads them doesn't need admin rights. Named view/edit
 * rather than viewer/editor because Role.EDITOR already means "marketing CMS
 * only".
 */
export enum FinanceAccess {
  NONE = 'none',
  VIEW = 'view',
  EDIT = 'edit',
}
