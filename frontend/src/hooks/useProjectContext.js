import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { projectsAPI, templatesAPI } from '../api/client';
import { buildFullHCL } from '../engine/templateEngine';
import { setLastProjectId, getLastProjectId } from '../utils/lastProjectStorage';
import sanitizeHcl from '../utils/sanitizeHcl';

export function useProjectContext() {
  const params = useParams();
  const { user } = useAuth();
  const [projectId, setProjectId] = useState(() => params.projectId || getLastProjectId(user?.id));
  const [project, setProject] = useState(null);
  const [resources, setResources] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [hcl, setHcl] = useState('');
  const [variables, setVariables] = useState({});
  const [outputs, setOutputs] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setProjectId(params.projectId || getLastProjectId(user?.id));
  }, [params.projectId, user?.id]);

  useEffect(() => {
    let active = true;
    if (!projectId) {
      setLoading(false);
      setError('Open a project from the Dashboard before using this feature.');
      return () => { active = false; };
    }

    setLoading(true);
    setError('');
    Promise.all([projectsAPI.get(projectId), templatesAPI.list()])
      .then(([projectRes, templateRes]) => {
        if (!active) return;
        const projectData = projectRes.data;
        const templateData = Array.isArray(templateRes.data) ? templateRes.data : [];
        const templateByType = new Map(templateData.map(t => [t.service_type, t]));

        const mappedResources = (projectData.resources || []).map(res => {
          const template = templateByType.get(res.service_type);
          return {
            ...res,
            _id: res.id,
            service_type: res.service_type,
            label: template?.label || res.resource_name || res.service_type,
            template_body: template?.template_body || '',
            config: typeof res.config === 'string' ? (() => {
              try { return JSON.parse(res.config); } catch (_) { return {}; }
            })() : (res.config || {}),
            hcl_output: sanitizeHcl(res.hcl_output || ''),
          };
        });

        const backendConfig = typeof projectData.backend_config === 'string'
          ? (() => { try { return JSON.parse(projectData.backend_config); } catch (_) { return {}; } })()
          : (projectData.backend_config || {});
        const nextVariables = backendConfig.variables && typeof backendConfig.variables === 'object'
          ? backendConfig.variables
          : {};
        const nextOutputs = backendConfig.outputs && typeof backendConfig.outputs === 'object'
          ? backendConfig.outputs
          : {};

        const generated = buildFullHCL(
          mappedResources,
          projectData.aws_region,
          projectData.environment,
          backendConfig,
          nextVariables,
          nextOutputs,
          projectData.name
        );
        const fullHcl = projectData.last_hcl?.trim() ? sanitizeHcl(projectData.last_hcl) : sanitizeHcl(generated);

        setProject(projectData);
        setResources(mappedResources);
        setTemplates(templateData);
        setVariables(nextVariables);
        setOutputs(nextOutputs);
        setHcl(fullHcl);
        setLastProjectId(user?.id, projectId);
      })
      .catch(e => {
        if (!active) return;
        setError(e.response?.data?.error || 'Could not load project context');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [projectId, user?.id]);

  return {
    projectId,
    project,
    resources,
    templates,
    hcl,
    setHcl,
    variables,
    setVariables,
    outputs,
    setOutputs,
    loading,
    error,
  };
}
