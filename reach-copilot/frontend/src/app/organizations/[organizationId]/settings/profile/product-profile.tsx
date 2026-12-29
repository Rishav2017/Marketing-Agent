"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { useOrganization } from "@/lib/organization";
import { OriginBadge } from "../origin-badge";
import { LoadError, LoadingRows, NotAllowed } from "../parts";
import { listFacts, productQuery, singleFacts, type Fact, type Product } from "./product";
import { ProductForm } from "./product-form";

export function ProductProfile() {
  const { can } = useOrganization();
  return can("view_work") ? <Profile /> : <NotAllowed who="Analysts see results only." />;
}

function Profile() {
  const organization = useOrganization();
  const product = useQuery(productQuery(organization));
  // The version being edited. A newer one that arrives meanwhile must not replace typed text.
  const [editing, setEditing] = useState<Product | null>(null);
  const [wasEditing, setWasEditing] = useState(false);
  const canEdit = organization.can("manage_settings") || organization.can("manage_discovery");

  if (editing) {
    return (
      <Card title="Edit the product profile" description="Empty a field to remove that fact.">
        <ProductForm
          key={editing.version}
          product={editing}
          onLatest={setEditing}
          onClose={() => {
            setEditing(null);
            setWasEditing(true);
          }}
        />
      </Card>
    );
  }

  const isEmpty = product.data && product.data.version === 0;
  const editButton = product.data && canEdit && (
    <Button
      variant={isEmpty ? "primary" : "secondary"}
      // Keyboard focus comes back here after the form closes.
      autoFocus={wasEditing}
      onClick={() => setEditing(product.data)}
    >
      {isEmpty ? "Add product facts" : "Edit"}
    </Button>
  );
  return (
    <Card
      title="Product profile"
      description="The confirmed facts about your product. Searches, scores and drafts rely on them."
      actions={!isEmpty && editButton}
    >
      {product.isPending ? (
        <LoadingRows label="Loading the product profile" />
      ) : product.isError ? (
        <LoadError title="The product profile could not be loaded" query={product} />
      ) : isEmpty ? (
        <EmptyState
          title="No product facts yet"
          description={
            canEdit
              ? "Describe what you sell, so we can find people who need it."
              : "An owner, admin or researcher can add them."
          }
          action={editButton}
        />
      ) : (
        <Facts facts={product.data.facts} />
      )}
    </Card>
  );
}

function Facts({ facts }: { facts: Product["facts"] }) {
  const rows = [...singleFacts, ...listFacts].map(({ name, label }) => ({
    name,
    label,
    facts: [facts[name] ?? []].flat(),
  }));
  return (
    <dl className="flex flex-col">
      {rows.map(({ name, label, facts }) => (
        <div
          key={name}
          className="grid gap-1 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0 md:grid-cols-[12rem_1fr] md:gap-4"
        >
          <dt className="font-medium">{label}</dt>
          {facts.length === 0 ? (
            <dd className="text-muted">Not filled in</dd>
          ) : (
            facts.map((fact) => <FactText key={fact.text} fact={fact} />)
          )}
        </div>
      ))}
    </dl>
  );
}

function FactText({ fact }: { fact: Fact }) {
  return (
    <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 md:col-start-2">
      <span className="max-w-prose min-w-0 wrap-anywhere whitespace-pre-line">{fact.text}</span>
      <OriginBadge origin={fact.origin} />
    </dd>
  );
}
