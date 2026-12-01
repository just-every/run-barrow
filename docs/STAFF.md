# Give a teammate limited access

In `/app`, the owner opens **Team → Invite staff**. Enter the exact individual email and name, choose a functional role and add each account and warehouse explicitly. Leave an unused warehouse scope empty. Select the needed reports only. Set allowances to zero unless the person is authorized to make those exceptions, enter a reason, then choose **Send native staff invitation**. A new person's grant becomes effective after they confirm the invitation. Team labels show native sign-in status and effective access separately.

For a report reviewer, choose **Analyst** and its one required report. Scope it to named accounts. In **Reports**, choose the **Entitled report** and **Report account**, then select **Read scoped report**. Analysts may see the account ID in the picker because they only have access to reports. Scoped access requires an authorized account or territory. Fulfillment also needs an authorized warehouse. Check the signed-in view and test one allowed and one excluded account. Owners can review or revoke the grant from **Team**.

## Rehearse locally without email delivery

From the running checkout, run `rer dev --as member`. It can reuse the current server. Open its private sign-in link in a separate browser profile and visit `/app` once. The local persona is an active native member at `member@dev.localhost` with no staff grant yet. The owner can then use **Team** with that exact email to give the member a functional grant. Barrow recognizes the active identity and applies the grant without sending an invitation. Refresh the member's `/app` and review the scoped report. Keep the owner and member browser profiles separate.

For a real invitation, use a configured mail provider and the teammate's real email. **Invitation requested** records the request. Verify that the teammate can receive and confirm it.

## Restore access after a move

Before moving, privately record each authorized teammate's exact email, role, account and warehouse IDs, reports, allowances, and any assignment or entitlements. **Team** displays the grants. Keep the access plan beside the private backup. In a fresh restore, previous staff grants are retained as revoked history and their native identities are excluded. Invite real staff again as the destination owner with freshly reviewed policies. Recreate any still-needed explicit rep assignments and verify scope using separate sign-ins before resuming.
