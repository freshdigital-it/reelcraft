import React, { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useDeleteLexiconMutation,
  useLexiconQuery,
  useUpsertLexiconMutation,
  type LexiconEntryRecord,
} from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";

export interface LexiconSettingsTabProps {
  clientSlug: string;
  lang: StudioUiLang;
  canEdit: boolean;
}

export const LexiconSettingsTab: React.FC<LexiconSettingsTabProps> = ({
  clientSlug,
  lang,
  canEdit,
}) => {
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const lexiconQuery = useLexiconQuery(clientSlug, Boolean(clientSlug));
  const upsertLexicon = useUpsertLexiconMutation(clientSlug);
  const deleteLexicon = useDeleteLexiconMutation(clientSlug);

  const [lexTerm, setLexTerm] = useState("");
  const [lexSpoken, setLexSpoken] = useState("");
  const [lexLang, setLexLang] = useState("id-ID");
  const [lexNote, setLexNote] = useState("");
  const [editingLexTerm, setEditingLexTerm] = useState<string | null>(null);

  const resetLexForm = () => {
    setLexTerm("");
    setLexSpoken("");
    setLexLang("id-ID");
    setLexNote("");
    setEditingLexTerm(null);
  };

  const handleLexEdit = (entry: LexiconEntryRecord) => {
    setEditingLexTerm(entry.term);
    setLexTerm(entry.term);
    setLexSpoken(entry.spoken);
    setLexLang(entry.languageCode || "id-ID");
    setLexNote(entry.note ?? "");
  };

  const handleLexSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const term = lexTerm.trim();
    const spoken = lexSpoken.trim();
    if (!term || !spoken) {
      pushNotice(
        t("Term dan pelafalan wajib diisi.", "Term and spoken form are required."),
        "warn",
      );
      return;
    }
    try {
      await upsertLexicon.mutateAsync({
        term,
        spoken,
        languageCode: lexLang,
        note: lexNote.trim() || undefined,
      });
      pushNotice(
        editingLexTerm
          ? t(`Entri "${term}" diperbarui.`, `Entry "${term}" updated.`)
          : t(`Entri "${term}" ditambahkan.`, `Entry "${term}" added.`),
        "success",
      );
      resetLexForm();
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal menyimpan entri.", "Failed to save entry."),
        "danger",
      );
    }
  };

  const handleLexDelete = async (entry: LexiconEntryRecord) => {
    try {
      await deleteLexicon.mutateAsync(entry.id);
      if (editingLexTerm === entry.term) resetLexForm();
      pushNotice(
        t(`Entri "${entry.term}" dihapus.`, `Entry "${entry.term}" deleted.`),
        "info",
      );
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal menghapus entri.", "Failed to delete entry."),
        "danger",
      );
    }
  };

  return (
    <div className="flex flex-col gap-4" role="tabpanel">
      {canEdit ? (
        <Card className="p-4">
          <form onSubmit={(e) => void handleLexSubmit(e)} className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-text">
                {editingLexTerm
                  ? t(`Ubah Entri: ${editingLexTerm}`, `Edit Entry: ${editingLexTerm}`)
                  : t("Tambah Entri Lexicon", "Add Lexicon Entry")}
              </h2>
              {editingLexTerm ? (
                <Button size="sm" variant="ghost" onClick={resetLexForm}>
                  {t("Batal", "Cancel")}
                </Button>
              ) : null}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Input
                id="lex-term"
                label={t("Istilah (Term)", "Term")}
                value={lexTerm}
                onChange={(e) => setLexTerm(e.target.value)}
                placeholder="PPF, Ceramic, HYROX"
                required
              />
              <Input
                id="lex-spoken"
                label={t("Pelafalan (Spoken)", "Spoken")}
                value={lexSpoken}
                onChange={(e) => setLexSpoken(e.target.value)}
                placeholder="pi-pi-ef"
                required
              />
              <Select
                id="lex-lang"
                label={t("Bahasa", "Language")}
                value={lexLang}
                onChange={(e) => setLexLang(e.target.value)}
              >
                <option value="id-ID">id-ID</option>
                <option value="en-US">en-US</option>
              </Select>
              <Input
                id="lex-note"
                label={t("Catatan (Opsional)", "Note (Optional)")}
                value={lexNote}
                onChange={(e) => setLexNote(e.target.value)}
                placeholder={t("Konteks pengucapan", "Pronunciation context")}
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button type="submit" variant="primary" disabled={upsertLexicon.isPending}>
                <Plus size={14} aria-hidden="true" />
                <span>
                  {upsertLexicon.isPending
                    ? t("Menyimpan...", "Saving...")
                    : editingLexTerm
                      ? t("Simpan Perubahan", "Save Changes")
                      : t("Tambah Entri", "Add Entry")}
                </span>
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {lexiconQuery.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : lexiconQuery.isError ? (
        <ErrorState
          message={t(
            "Gagal memuat pronunciation lexicon workspace.",
            "Failed to load workspace pronunciation lexicon.",
          )}
          onRetry={() => void lexiconQuery.refetch()}
          retryLabel={t("Coba lagi", "Retry")}
        />
      ) : (lexiconQuery.data ?? []).length === 0 ? (
        <EmptyState
          title={t(
            "Belum ada entri lexicon untuk workspace ini.",
            "No lexicon entries for this workspace yet.",
          )}
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-border bg-surface-2 px-4 py-2.5">
            <span className="text-xs font-semibold text-text">
              {t("Daftar Entri", "Entries")}
            </span>
            <Badge tone="neutral" className="tabular-nums">
              {(lexiconQuery.data ?? []).length}
            </Badge>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-surface-2/60 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  <th className="px-4 py-2.5">Term</th>
                  <th className="px-4 py-2.5">Spoken</th>
                  <th className="px-4 py-2.5">{t("Bahasa", "Language")}</th>
                  <th className="px-4 py-2.5">{t("Catatan", "Note")}</th>
                  {canEdit ? (
                    <th className="px-4 py-2.5 text-right">{t("Aksi", "Actions")}</th>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(lexiconQuery.data ?? []).map((entry) => (
                  <tr key={entry.id} className="hover:bg-surface-2/50">
                    <td className="px-4 py-2.5 font-semibold text-text">{entry.term}</td>
                    <td className="px-4 py-2.5 text-text">{entry.spoken}</td>
                    <td className="px-4 py-2.5">
                      <Badge tone="neutral">{entry.languageCode}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-muted">{entry.note || "-"}</td>
                    {canEdit ? (
                      <td className="px-4 py-2.5">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handleLexEdit(entry)}
                            aria-label={t(`Ubah ${entry.term}`, `Edit ${entry.term}`)}
                          >
                            <Pencil size={12} aria-hidden="true" />
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={deleteLexicon.isPending}
                            onClick={() => void handleLexDelete(entry)}
                            aria-label={t(`Hapus ${entry.term}`, `Delete ${entry.term}`)}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
};
