defmodule Manipulators.Outgoing.PutAllowedGroupsInSession do
  @behaviour ProxyManipulator

  @impl true
  def headers(headers, {frontend_connection, backend_connection}) do
    now = System.os_time(:second)
    was_unauthorized = SessionInvalidation.query( frontend_connection, { :_, :unauthorized } )

    backend_allowed_groups =
      headers
      |> List.keyfind("mu-auth-allowed-groups", 0, {nil, nil})
      |> elem(1)

    frontend_connection =
      if backend_allowed_groups != nil do
        frontend_connection =
          frontend_connection
          |> Plug.Conn.assign(:mu_auth_allowed_groups, backend_allowed_groups)
          |> Plug.Conn.assign(:session_allowed_groups_set_at, now)

        if was_unauthorized do
          SessionInvalidation.resolve(frontend_connection, :allowed_groups_revoked)
        else
          frontend_connection
        end
      else
        frontend_connection
      end

    if Application.get_env(:mu_identifier, :log_outgoing_allowed_groups)
       || Application.get_env(:mu_identifier, :log_allowed_groups)
    do
      IO.inspect(frontend_connection.assigns[:mu_auth_allowed_groups], label: "Outgoing allowed groups")
    end

    {headers, {frontend_connection, backend_connection}}
  end

  @impl true
  def chunk(_, _), do: :skip

  @impl true
  def finish(_, _), do: :skip

end
