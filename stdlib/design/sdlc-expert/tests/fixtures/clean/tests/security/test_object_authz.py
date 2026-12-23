"""Object-level authorisation: this principal may read THAT invoice.

Authorisation is checked at the object, not at the route. Broken object-level
authorisation is the single most common serious finding in billing systems, so there
is at least one test per protected resource.
"""
import pytest

PROTECTED = ["invoice", "invoice_line", "payment", "credit_note", "export_job"]


@pytest.mark.parametrize("resource", PROTECTED)
def test_cross_tenant_read_is_denied(client, other_tenant_object, resource):
    target = other_tenant_object(resource)
    response = client.get(f"/v1/{resource}s/{target.id}")
    assert response.status_code == 404, "a cross-tenant read must not confirm existence"


@pytest.mark.parametrize("resource", PROTECTED)
def test_cross_tenant_write_is_denied(client, other_tenant_object, resource):
    target = other_tenant_object(resource)
    assert client.patch(f"/v1/{resource}s/{target.id}", json={}).status_code == 404


def test_admin_path_requires_elevated_scope(client):
    assert client.post("/v1/admin/void-invoices", json={}).status_code == 403
