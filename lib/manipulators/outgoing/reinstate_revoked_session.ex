defmodule Manipulators.Outgoing.ReinstateRevokedSession do
  @behaviour ProxyManipulator

  @impl true
  def headers(headers, {frontend_connection, backend_connection}) do

    if List.keyfind(headers, "mu-reinstate-session", 0)
    && SessionInvalidation.unauthorized?( frontend_connection)
      do
      frontend_connection.assigns[:revoked_mu_session_id]
      |> RevocationStore.reinstate_mu_session_id()

      frontend_connection =
        frontend_connection
        |> Plug.Conn.assign(:reinstate_revoked_session, true)
        |> Plug.Conn.assign(:mu_auth_allowed_groups, frontend_connection.assigns[:revoked_mu_auth_allowed_groups])
        |> Plug.Conn.assign(:session_allowed_groups_set_at, System.os_time(:second))
        |> SessionInvalidation.resolve(:allowed_groups_revoked)
        |> SessionInvalidation.resolve(:session_id_revoked)
        |> SessionInvalidation.resolve(:invalid_session_cookie)
        |> SessionInvalidation.resolve(:invalid_jwt_token)

      {headers, {frontend_connection, backend_connection}}
    else
      {headers, {frontend_connection, backend_connection}}
    end
  end

  @impl true
  def chunk(_, _), do: :skip

  @impl true
  def finish(_, _), do: :skip
end
